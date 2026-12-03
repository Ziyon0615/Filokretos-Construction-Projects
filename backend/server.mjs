import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import ExcelJS from "exceljs";
import { parseConsolidationWorkbook, WorkbookValidationError } from "./consolidation-workbook.mjs";
import { closeDatabase, initializeDatabase, pool } from "./database.mjs";

const port = Number(process.env.PORT ?? 4000);
const sessionHours = Number(process.env.SESSION_HOURS ?? 8);
const allowedOrigins = new Set((process.env.FRONTEND_ORIGIN ?? "http://localhost:3000").split(",").map((value) => value.trim()).filter(Boolean));
const cookieSecure = process.env.COOKIE_SECURE === "true";
const cookieSameSite = process.env.COOKIE_SAME_SITE ?? "Lax";
const adminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
const adminPassword = process.env.ADMIN_PASSWORD ?? "";
const adminDisplayName = process.env.ADMIN_DISPLAY_NAME?.trim() || "Filokreto Director";
const loadDefaultDataset = process.env.LOAD_DEFAULT_DATASET !== "false";
const defaultDatasetVersion = "chicken-shed-consolidation-2026-11-27";

function hashPassword(password, salt) {
  return scryptSync(password, salt, 64).toString("hex");
}

function hashToken(token) {
  return createHash("sha256").update(token).digest("hex");
}

async function seedDatabase() {
  if (!adminEmail || !/^\S+@\S+\.\S+$/.test(adminEmail)) {
    throw new Error("ADMIN_EMAIL is required and must be a valid email address.");
  }
  if (adminPassword.length < 12) {
    throw new Error("ADMIN_PASSWORD is required and must contain at least 12 characters.");
  }

  const salt = randomBytes(16).toString("hex");
  const { rows: userRows } = await pool.query(`INSERT INTO users (email, display_name, role, password_hash, password_salt)
    VALUES ($1, $2, 'director', $3, $4)
    ON CONFLICT (email) DO UPDATE SET display_name = EXCLUDED.display_name, role = EXCLUDED.role,
      password_hash = EXCLUDED.password_hash, password_salt = EXCLUDED.password_salt
    RETURNING id`,
  [adminEmail, adminDisplayName, hashPassword(adminPassword, salt), salt]);

  if (!loadDefaultDataset) return;
  const { rows: metadataRows } = await pool.query("SELECT value FROM app_metadata WHERE key = 'default_dataset_version'");
  if (metadataRows[0]?.value === defaultDatasetVersion) return;
  const workbook = await readFile(new URL("../sample-data/Chicken_Shed_Consolidation.xlsx", import.meta.url));
  const model = await parseConsolidationWorkbook(workbook);
  await replaceDataset(model, "Chicken_Shed_Consolidation.xlsx", userRows[0].id, { markDefault: true });
}

function setCors(request, response) {
  const origin = request.headers.origin;
  if (origin && allowedOrigins.has(origin)) {
    response.setHeader("Access-Control-Allow-Origin", origin);
    response.setHeader("Vary", "Origin");
    response.setHeader("Access-Control-Allow-Credentials", "true");
    response.setHeader("Access-Control-Allow-Headers", "Content-Type, X-File-Name");
    response.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  }
  return !origin || allowedOrigins.has(origin);
}

function sendJson(response, status, payload, headers = {}) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers });
  response.end(JSON.stringify(payload));
}

async function readJson(request) {
  let body = "";
  for await (const chunk of request) {
    body += chunk;
    if (body.length > 1_000_000) throw new Error("Request body is too large");
  }
  return body ? JSON.parse(body) : {};
}

async function readBuffer(request, limit = 10_000_000) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new ValidationError("The import file exceeds the 10 MB limit.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

class ValidationError extends Error {}

function cookieValue(request, name) {
  const cookies = (request.headers.cookie ?? "").split(";");
  for (const cookie of cookies) {
    const [key, ...value] = cookie.trim().split("=");
    if (key === name) return decodeURIComponent(value.join("="));
  }
  return null;
}

async function sessionUser(request) {
  const token = cookieValue(request, "filokreto_session");
  if (!token) return null;
  const now = new Date().toISOString();
  await pool.query("DELETE FROM sessions WHERE expires_at <= $1", [now]);
  const { rows } = await pool.query(`SELECT users.id, users.email, users.display_name AS "displayName", users.role
    FROM sessions JOIN users ON users.id = sessions.user_id
    WHERE sessions.token_hash = $1 AND sessions.expires_at > $2`, [hashToken(token), now]);
  return rows[0] ?? null;
}

function sessionCookie(token, maxAge) {
  const secure = cookieSecure ? "; Secure" : "";
  return `filokreto_session=${encodeURIComponent(token)}; HttpOnly; Path=/; Max-Age=${maxAge}; SameSite=${cookieSameSite}${secure}`;
}

function mapTrip(row) {
  return {
    id: row.id, farm: row.farm, startDate: row.start_date, endDate: row.end_date, batchSize: row.batch_size,
    flightCost: row.flight_cost_cents / 100, accommodation: row.accommodation_cents / 100,
    allowance: row.allowance_cents / 100, nzLabour: row.nz_labour_cents / 100, auCost: row.au_cost_cents / 100,
  };
}

function mapShed(row) {
  return {
    id: row.id, farm: row.farm, tripId: row.trip_id, areaSqm: row.area_sqm,
    directCost: row.direct_cost_cents / 100, revenue: row.revenue_cents / 100,
    completionDate: row.completion_date, status: row.status,
  };
}

function requiredText(row, column, rowNumber) {
  const value = String(row[column] ?? "").trim();
  if (!value) throw new ValidationError(`Row ${rowNumber}: ${column} is required.`);
  return value;
}

function requiredNumber(row, column, rowNumber, { positive = false, nonNegative = false, integer = false } = {}) {
  const value = Number(row[column]);
  if (!Number.isFinite(value) || (positive && value <= 0) || (nonNegative && value < 0) || (integer && !Number.isInteger(value))) {
    const qualifier = positive ? " positive" : nonNegative ? " non-negative" : "";
    throw new ValidationError(`Row ${rowNumber}: ${column} must be a valid${qualifier}${integer ? " whole" : ""} number.`);
  }
  return value;
}

function requiredDate(row, column, rowNumber) {
  const value = requiredText(row, column, rowNumber);
  const date = new Date(value.length === 10 ? `${value}T00:00:00Z` : value);
  if (Number.isNaN(date.getTime())) throw new ValidationError(`Row ${rowNumber}: ${column} must be a valid date.`);
  return date.toISOString().slice(0, 10);
}

async function replaceDataset(model, filename, userId, { markDefault = false } = {}) {
  const batchId = randomUUID();
  const importedRows = Object.values(model.sourceRows).reduce((sum, rows) => sum + rows.length, 0);
  const client = await pool.connect();
  await client.query("BEGIN");
  try {
    await client.query("DELETE FROM sheds");
    await client.query("DELETE FROM trips");
    await client.query("DELETE FROM import_batches");

    await client.query(
      "INSERT INTO import_batches (id, source, filename, row_count, imported_by) VALUES ($1, $2, $3, $4, $5)",
      [batchId, "Consolidation workbook", filename, importedRows, userId],
    );

    for (const trip of model.trips) {
      await client.query(`INSERT INTO trips (id, farm, start_date, end_date, batch_size, flight_cost_cents, accommodation_cents, allowance_cents, nz_labour_cents, au_cost_cents)
        VALUES ($1, $2, $3, $4, $5, $6, 0, $7, $8, $9)`, [
        trip.id,
        trip.farm,
        trip.startDate,
        trip.endDate,
        trip.batchSize,
        Math.round(trip.flightCost * 100),
        Math.round(trip.allowance * 100),
        Math.round(trip.nzLabour * 100),
        Math.round(trip.auCost * 100),
      ]);
    }

    for (const shed of model.sheds) {
      await client.query(`INSERT INTO sheds (id, farm, trip_id, area_sqm, direct_cost_cents, revenue_cents, completion_date, status)
        VALUES ($1, $2, $3, $4, $5, $6, $7, 'Complete')`, [
        shed.id,
        shed.farm,
        shed.tripId,
        shed.areaSqm,
        Math.round(shed.directCost * 100),
        Math.round(shed.revenue * 100),
        shed.completionDate,
      ]);
    }

    for (const [sheet, rows] of Object.entries(model.sourceRows)) {
      for (const { rowNumber, record } of rows) {
        await client.query(
          "INSERT INTO import_rows (batch_id, row_number, data_json) VALUES ($1, $2, $3)",
          [batchId, rowNumber, JSON.stringify({ sheet, ...record })],
        );
      }
    }

    if (markDefault) {
      await client.query(`INSERT INTO app_metadata (key, value, updated_at)
        VALUES ('default_dataset_version', $1, CURRENT_TIMESTAMP)
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = CURRENT_TIMESTAMP`, [defaultDatasetVersion]);
    }
    await client.query("COMMIT");
    return { batchId, importedRows };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function createMarginReport({ farm, tripId, period }) {
  const conditions = [];
  const parameters = [];
  if (farm) {
    parameters.push(farm);
    conditions.push(`sheds.farm = $${parameters.length}`);
  }
  if (tripId) {
    parameters.push(tripId);
    conditions.push(`sheds.trip_id = $${parameters.length}`);
  }
  if (period) {
    parameters.push(`${period}-%`);
    conditions.push(`sheds.completion_date LIKE $${parameters.length}`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const { rows } = await pool.query(`SELECT sheds.*, trips.batch_size, trips.flight_cost_cents, trips.accommodation_cents,
      trips.allowance_cents, trips.nz_labour_cents, trips.au_cost_cents
    FROM sheds JOIN trips ON trips.id = sheds.trip_id
    ${where}
    ORDER BY sheds.completion_date DESC, sheds.id`, parameters);

  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Filokreto Cost & Margin Monitor";
  workbook.created = new Date();
  const worksheet = workbook.addWorksheet("Margin report", { views: [{ state: "frozen", ySplit: 1 }] });
  worksheet.columns = [
    { header: "Shed ID", key: "shedId", width: 18 },
    { header: "Farm", key: "farm", width: 24 },
    { header: "Trip ID", key: "tripId", width: 15 },
    { header: "Completion Date", key: "completionDate", width: 17 },
    { header: "Area sqm", key: "areaSqm", width: 13 },
    { header: "Revenue AUD", key: "revenue", width: 17 },
    { header: "Direct Cost AUD", key: "directCost", width: 18 },
    { header: "Allocated Trip Cost AUD", key: "logistics", width: 23 },
    { header: "Total Cost AUD", key: "totalCost", width: 17 },
    { header: "Margin AUD", key: "margin", width: 16 },
    { header: "Margin Percent", key: "marginPct", width: 17 },
  ];

  for (const row of rows) {
    const tripCostCents = row.flight_cost_cents + row.allowance_cents + row.nz_labour_cents + row.au_cost_cents;
    const logistics = tripCostCents / row.batch_size / 100;
    const directCost = row.direct_cost_cents / 100;
    const revenue = row.revenue_cents / 100;
    const totalCost = directCost + logistics;
    const margin = revenue - totalCost;
    worksheet.addRow({
      shedId: row.id,
      farm: row.farm,
      tripId: row.trip_id,
      completionDate: row.completion_date,
      areaSqm: row.area_sqm,
      revenue,
      directCost,
      logistics,
      totalCost,
      margin,
      marginPct: revenue ? margin / revenue : 0,
    });
  }

  const header = worksheet.getRow(1);
  header.height = 26;
  header.font = { bold: true, color: { argb: "FFFFFFFF" } };
  header.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF286FD7" } };
  header.alignment = { vertical: "middle", horizontal: "center" };
  worksheet.autoFilter = { from: "A1", to: "K1" };
  worksheet.getColumn("completionDate").numFmt = "yyyy-mm-dd";
  worksheet.getColumn("areaSqm").numFmt = "0.00";
  for (const key of ["revenue", "directCost", "logistics", "totalCost", "margin"]) worksheet.getColumn(key).numFmt = '"$"#,##0.00';
  worksheet.getColumn("marginPct").numFmt = "0.00%";
  return workbook.xlsx.writeBuffer();
}

const server = createServer(async (request, response) => {
  if (!setCors(request, response)) return sendJson(response, 403, { error: "Origin is not allowed" });
  if (request.method === "OPTIONS") return response.writeHead(204).end();

  const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);

  try {
    if (request.method === "GET" && url.pathname === "/api/health") {
      await pool.query("SELECT 1");
      return sendJson(response, 200, { status: "ok", database: "postgres" });
    }

    if (request.method === "POST" && url.pathname === "/api/auth/login") {
      const { email = "", password = "" } = await readJson(request);
      const { rows } = await pool.query("SELECT * FROM users WHERE email = $1", [String(email).trim().toLowerCase()]);
      const user = rows[0];
      const suppliedHash = user ? Buffer.from(hashPassword(String(password), user.password_salt), "hex") : Buffer.alloc(64);
      const storedHash = user ? Buffer.from(user.password_hash, "hex") : Buffer.alloc(64, 1);
      if (!user || !timingSafeEqual(suppliedHash, storedHash)) return sendJson(response, 401, { error: "Invalid email or password" });

      const token = randomBytes(32).toString("base64url");
      const expiresAt = new Date(Date.now() + sessionHours * 60 * 60 * 1000).toISOString();
      await pool.query("INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES ($1, $2, $3, $4)", [randomUUID(), user.id, hashToken(token), expiresAt]);
      return sendJson(response, 200, { user: { id: user.id, email: user.email, displayName: user.display_name, role: user.role } }, { "Set-Cookie": sessionCookie(token, sessionHours * 60 * 60) });
    }

    if (request.method === "GET" && url.pathname === "/api/auth/session") {
      const user = await sessionUser(request);
      return user ? sendJson(response, 200, { user }) : sendJson(response, 401, { error: "Not authenticated" });
    }

    if (request.method === "POST" && url.pathname === "/api/auth/logout") {
      const token = cookieValue(request, "filokreto_session");
      if (token) await pool.query("DELETE FROM sessions WHERE token_hash = $1", [hashToken(token)]);
      return sendJson(response, 200, { ok: true }, { "Set-Cookie": sessionCookie("", 0) });
    }

    if (request.method === "GET" && url.pathname === "/api/dashboard") {
      if (!await sessionUser(request)) return sendJson(response, 401, { error: "Not authenticated" });
      const [tripResult, shedResult] = await Promise.all([
        pool.query("SELECT * FROM trips ORDER BY start_date"),
        pool.query("SELECT * FROM sheds ORDER BY completion_date DESC, id"),
      ]);
      const trips = tripResult.rows.map(mapTrip);
      const sheds = shedResult.rows.map(mapShed);
      return sendJson(response, 200, { trips, sheds });
    }

    if (request.method === "GET" && url.pathname === "/api/exports/margin-report") {
      if (!await sessionUser(request)) return sendJson(response, 401, { error: "Not authenticated" });
      const farm = url.searchParams.get("farm")?.trim() ?? "";
      const tripId = url.searchParams.get("tripId")?.trim() ?? "";
      const period = url.searchParams.get("period")?.trim() ?? "";
      if (period && !/^\d{4}$/.test(period)) throw new ValidationError("The report period must be a four-digit year.");
      const buffer = await createMarginReport({ farm, tripId, period });
      response.writeHead(200, {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": 'attachment; filename="filokreto-margin-report.xlsx"',
        "Cache-Control": "no-store",
      });
      return response.end(Buffer.from(buffer));
    }

    if (request.method === "POST" && url.pathname === "/api/imports/consolidation") {
      const user = await sessionUser(request);
      if (!user) return sendJson(response, 401, { error: "Not authenticated" });
      const filename = decodeURIComponent(String(request.headers["x-file-name"] ?? "import.xlsx"));
      if (!/\.xlsx$/i.test(filename)) throw new ValidationError("Only a consolidated .xlsx workbook is accepted.");
      let model;
      try {
        model = await parseConsolidationWorkbook(await readBuffer(request));
      } catch (error) {
        if (error instanceof WorkbookValidationError) throw new ValidationError(error.message);
        throw error;
      }
      const result = await replaceDataset(model, filename, user.id);
      return sendJson(response, 201, {
        ...result,
        source: "Consolidation workbook",
        trips: model.trips.length,
        sheds: model.sheds.length,
        summary: model.summary,
        updatesDashboard: true,
      });
    }

    if (request.method === "POST" && url.pathname === "/api/projects") {
      const user = await sessionUser(request);
      if (!user) return sendJson(response, 401, { error: "Not authenticated" });
      const project = await readJson(request);
      const id = requiredText(project, "id", 1);
      const tripId = requiredText(project, "tripId", 1);
      const areaSqm = requiredNumber(project, "areaSqm", 1, { positive: true });
      const directCost = requiredNumber(project, "directCost", 1, { nonNegative: true });
      const revenue = requiredNumber(project, "revenue", 1, { nonNegative: true });
      const completionDate = requiredDate(project, "completionDate", 1);
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const { rows: tripRows } = await client.query("SELECT farm FROM trips WHERE id = $1 FOR UPDATE", [tripId]);
        const trip = tripRows[0];
        if (!trip) throw new ValidationError("Select an existing trip for this project.");
        const { rows: existingRows } = await client.query("SELECT id FROM sheds WHERE id = $1", [id]);
        if (existingRows[0]) throw new ValidationError("A project with this Shed ID already exists.");
        const { rows: projectRows } = await client.query(`INSERT INTO sheds (id, farm, trip_id, area_sqm, direct_cost_cents, revenue_cents, completion_date, status)
          VALUES ($1, $2, $3, $4, $5, $6, $7, 'Complete') RETURNING *`, [
          id, trip.farm, tripId, areaSqm, Math.round(directCost * 100), Math.round(revenue * 100), completionDate,
        ]);
        const { rows: countRows } = await client.query("SELECT COUNT(*)::int AS count FROM sheds WHERE trip_id = $1", [tripId]);
        await client.query("UPDATE trips SET batch_size = $1 WHERE id = $2", [countRows[0].count, tripId]);
        await client.query("COMMIT");
        return sendJson(response, 201, { project: mapShed(projectRows[0]), tripBatchSize: countRows[0].count });
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    }

    return sendJson(response, 404, { error: "Not found" });
  } catch (error) {
    console.error(error);
    if (error instanceof ValidationError) return sendJson(response, 400, { error: error.message });
    return sendJson(response, 500, { error: "Internal server error" });
  }
});

await initializeDatabase();
await seedDatabase();

server.listen(port, "0.0.0.0", () => {
  console.log(`Filokreto API listening on http://localhost:${port}`);
});

function shutdown() {
  server.close(async () => {
    await closeDatabase();
    process.exit(0);
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
