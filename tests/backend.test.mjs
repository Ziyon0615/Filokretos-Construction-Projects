import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import test from "node:test";
import ExcelJS from "exceljs";

test("PostgreSQL API imports one consolidation workbook and replaces the active dataset", async (context) => {
  const testPort = 41000 + (process.pid % 1000);
  const origin = "http://localhost:3000";
  const baseUrl = `http://127.0.0.1:${testPort}`;
  const adminEmail = "owner@example.com";
  const adminPassword = "Test-only-password-2026!";
  const child = spawn(process.execPath, ["backend/server.mjs"], {
    cwd: new URL("..", import.meta.url),
    env: {
      ...process.env,
      PORT: String(testPort),
      FRONTEND_ORIGIN: origin,
      USE_IN_MEMORY_DATABASE: "true",
      LOAD_DEFAULT_DATASET: "true",
      ADMIN_EMAIL: adminEmail,
      ADMIN_PASSWORD: adminPassword,
    },
    stdio: "ignore",
  });

  context.after(async () => {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await new Promise((resolve) => child.once("exit", resolve));
    }
  });

  let healthy = false;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) {
        assert.equal((await response.json()).database, "postgres");
        healthy = true;
        break;
      }
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  assert.equal(healthy, true, "backend did not become healthy");

  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ email: adminEmail, password: adminPassword }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
  assert.ok(cookie?.startsWith("filokreto_session="));

  const seededDashboard = await fetch(`${baseUrl}/api/dashboard`, { headers: { Cookie: cookie, Origin: origin } }).then((response) => response.json());
  assert.equal(seededDashboard.trips.length, 14);
  assert.equal(seededDashboard.sheds.length, 52);

  const invalidWorkbook = await fetch(`${baseUrl}/api/imports/consolidation`, {
    method: "POST",
    headers: {
      Cookie: cookie,
      Origin: origin,
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "X-File-Name": "invalid.xlsx",
    },
    body: Buffer.from("This is not an Excel workbook."),
  });
  assert.equal(invalidWorkbook.status, 400);
  const dashboardAfterInvalidImport = await fetch(`${baseUrl}/api/dashboard`, { headers: { Cookie: cookie, Origin: origin } }).then((response) => response.json());
  assert.equal(dashboardAfterInvalidImport.trips.length, 14);
  assert.equal(dashboardAfterInvalidImport.sheds.length, 52);

  const oldTemplate = await fetch(`${baseUrl}/api/templates/trip-log`, { headers: { Cookie: cookie, Origin: origin } });
  assert.equal(oldTemplate.status, 404);
  const oldDatasetImport = await fetch(`${baseUrl}/api/imports/trip-log`, {
    method: "POST",
    headers: { Cookie: cookie, Origin: origin, "X-File-Name": "trip-log.xlsx" },
  });
  assert.equal(oldDatasetImport.status, 404);

  const workbook = await readFile(new URL("../sample-data/Chicken_Shed_Consolidation.xlsx", import.meta.url));
  const imported = await fetch(`${baseUrl}/api/imports/consolidation`, {
    method: "POST",
    headers: {
      Cookie: cookie,
      Origin: origin,
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "X-File-Name": "Chicken_Shed_Consolidation.xlsx",
    },
    body: workbook,
  });
  assert.equal(imported.status, 201);
  const importResult = await imported.json();
  assert.equal(importResult.importedRows, 358);
  assert.equal(importResult.trips, 14);
  assert.equal(importResult.sheds, 52);
  assert.ok(Math.abs(importResult.summary.revenue - 2_512_764.8) < 0.01);
  assert.ok(Math.abs(importResult.summary.totalCost - 1_844_132.974055379) < 0.01);
  assert.ok(Math.abs(importResult.summary.margin - 668_631.825944621) < 0.01);

  const dashboard = await fetch(`${baseUrl}/api/dashboard`, { headers: { Cookie: cookie, Origin: origin } });
  assert.equal(dashboard.status, 200);
  const data = await dashboard.json();
  assert.equal(data.trips.length, 14);
  assert.equal(data.sheds.length, 52);
  const firstTrip = data.trips.find((trip) => trip.id === "T-01");
  assert.deepEqual(
    { batchSize: firstTrip.batchSize, flightCost: firstTrip.flightCost, allowance: firstTrip.allowance, nzLabour: firstTrip.nzLabour, auCost: firstTrip.auCost },
    { batchSize: 5, flightCost: 14574.9, allowance: 6750.28, nzLabour: 120334.09, auCost: 0 },
  );
  const tripById = new Map(data.trips.map((trip) => [trip.id, trip]));
  const dashboardRevenue = data.sheds.reduce((sum, shed) => sum + shed.revenue, 0);
  const dashboardCost = data.sheds.reduce((sum, shed) => {
    const trip = tripById.get(shed.tripId);
    return sum + shed.directCost + (trip.flightCost + trip.allowance + trip.nzLabour + trip.auCost) / trip.batchSize;
  }, 0);
  assert.ok(Math.abs(dashboardRevenue - 2_512_764.8) < 0.01);
  assert.ok(Math.abs(dashboardCost - 1_844_132.974055379) < 0.1);
  assert.ok(Math.abs((dashboardRevenue - dashboardCost) - 668_631.825944621) < 0.1);

  const createProject = await fetch(`${baseUrl}/api/projects`, {
    method: "POST",
    headers: { Cookie: cookie, Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ id: "TEMP-SHED", tripId: "T-01", areaSqm: 100, directCost: 5000, revenue: 30000, completionDate: "2024-05-31" }),
  });
  assert.equal(createProject.status, 201);
  const createResult = await createProject.json();
  assert.equal(createResult.project.farm, "Meriki Farm 2");
  assert.equal(createResult.tripBatchSize, 6);

  const updatedDashboard = await fetch(`${baseUrl}/api/dashboard`, { headers: { Cookie: cookie, Origin: origin } }).then((response) => response.json());
  assert.equal(updatedDashboard.sheds.length, 53);
  assert.equal(updatedDashboard.sheds.some((shed) => shed.id === "TEMP-SHED"), true);
  assert.equal(updatedDashboard.trips.find((trip) => trip.id === "T-01").batchSize, 6);
  const updatedTripById = new Map(updatedDashboard.trips.map((trip) => [trip.id, trip]));
  const updatedRevenue = updatedDashboard.sheds.reduce((sum, shed) => sum + shed.revenue, 0);
  const updatedCost = updatedDashboard.sheds.reduce((sum, shed) => {
    const trip = updatedTripById.get(shed.tripId);
    return sum + shed.directCost + (trip.flightCost + trip.allowance + trip.nzLabour + trip.auCost) / trip.batchSize;
  }, 0);
  assert.ok(Math.abs(updatedRevenue - (dashboardRevenue + 30_000)) < 0.01);
  assert.ok(Math.abs(updatedCost - (dashboardCost + 5_000)) < 0.1);

  const reimported = await fetch(`${baseUrl}/api/imports/consolidation`, {
    method: "POST",
    headers: { Cookie: cookie, Origin: origin, "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "X-File-Name": "replacement.xlsx" },
    body: workbook,
  });
  assert.equal(reimported.status, 201);
  const replacedDashboard = await fetch(`${baseUrl}/api/dashboard`, { headers: { Cookie: cookie, Origin: origin } }).then((response) => response.json());
  assert.equal(replacedDashboard.sheds.length, 52);
  assert.equal(replacedDashboard.sheds.some((shed) => shed.id === "TEMP-SHED"), false);

  const exportResponse = await fetch(`${baseUrl}/api/exports/margin-report?tripId=T-01&period=2024`, { headers: { Cookie: cookie, Origin: origin } });
  assert.equal(exportResponse.status, 200);
  assert.match(exportResponse.headers.get("content-type") ?? "", /spreadsheetml/);
  const report = new ExcelJS.Workbook();
  await report.xlsx.load(Buffer.from(await exportResponse.arrayBuffer()));
  const reportSheet = report.getWorksheet("Margin report");
  assert.ok(reportSheet);
  assert.equal(reportSheet.rowCount, 6);
  assert.ok(Math.abs(reportSheet.getCell("H2").value - 28_331.854) < 0.02);

  const unauthorizedImport = await fetch(`${baseUrl}/api/imports/consolidation`, { method: "POST" });
  assert.equal(unauthorizedImport.status, 401);
});
