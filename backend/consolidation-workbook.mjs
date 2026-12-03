import ExcelJS from "exceljs";

const sheetDefinitions = {
  Shed_Master: { headers: ["shed_id", "farm", "trip_id", "area_sqm", "direct_floor_cost", "contract_revenue", "completion_date"], key: "shed_id", numeric: "area_sqm" },
  Trip_Log: { headers: ["trip_id", "farm", "start_date", "end_date", "sheds_completed", "flight_cost", "food_allowance"], key: "trip_id", numeric: "sheds_completed" },
  NZ_Invoices: { headers: ["invoice_id", "invoice_month", "trip_id", "labour_cost", "other_expenses", "total"], key: "invoice_id", month: "invoice_month" },
  OZ_Xero_Costs: { headers: ["date", "trip_id", "farm", "category", "amount", "reference_id"], key: "date", numeric: "amount" },
  FX_Rates: { headers: ["month", "nzd_to_aud_rate"], key: "month", month: "month" },
};

export class WorkbookValidationError extends Error {}

function cellValue(value) {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (value && typeof value === "object") {
    if ("result" in value) return cellValue(value.result);
    if ("richText" in value) return value.richText.map((part) => part.text).join("");
    if ("text" in value) return value.text;
  }
  return value ?? "";
}

function normalizeHeader(value) {
  return String(cellValue(value))
    .trim()
    .toLowerCase()
    .replace(/\s*\([^)]*\)\s*/g, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function findHeader(worksheet, requiredHeaders) {
  for (let rowNumber = 1; rowNumber <= Math.min(worksheet.actualRowCount, 20); rowNumber += 1) {
    const row = worksheet.getRow(rowNumber);
    const headers = row.values.slice(1).map(normalizeHeader);
    if (requiredHeaders.every((header) => headers.includes(header))) return { rowNumber, headers };
  }
  throw new WorkbookValidationError(`${worksheet.name}: required columns were not found (${requiredHeaders.join(", ")}).`);
}

function readSheet(workbook, sheetName, definition) {
  const worksheet = workbook.getWorksheet(sheetName);
  if (!worksheet) throw new WorkbookValidationError(`Missing required worksheet: ${sheetName}.`);
  const { rowNumber: headerRow, headers } = findHeader(worksheet, definition.headers);
  const rows = [];
  for (let rowNumber = headerRow + 1; rowNumber <= worksheet.actualRowCount; rowNumber += 1) {
    const row = worksheet.getRow(rowNumber);
    const record = Object.fromEntries(headers.map((header, index) => [header, cellValue(row.getCell(index + 1).value)]));
    const hasKey = String(record[definition.key] ?? "").trim() !== "";
    const numericIndicator = definition.numeric ? String(record[definition.numeric] ?? "").trim() : "";
    const hasNumericIndicator = !definition.numeric || (numericIndicator !== "" && Number.isFinite(Number(numericIndicator)));
    const hasMonthIndicator = !definition.month || /^\d{4}-(0[1-9]|1[0-2])$/.test(String(record[definition.month] ?? "").trim());
    if (hasKey && hasNumericIndicator && hasMonthIndicator) rows.push({ rowNumber, record });
  }
  if (!rows.length) throw new WorkbookValidationError(`${sheetName}: the sheet contains no data rows.`);
  return rows;
}

function text(record, column, sheet, rowNumber) {
  const value = String(record[column] ?? "").trim();
  if (!value) throw new WorkbookValidationError(`${sheet} row ${rowNumber}: ${column} is required.`);
  return value;
}

function number(record, column, sheet, rowNumber, { nonNegative = false, positive = false, blankAsZero = false } = {}) {
  const raw = record[column];
  if (blankAsZero && String(raw ?? "").trim() === "") return 0;
  const value = Number(raw);
  if (!Number.isFinite(value) || (nonNegative && value < 0) || (positive && value <= 0)) {
    throw new WorkbookValidationError(`${sheet} row ${rowNumber}: ${column} must be a valid${positive ? " positive" : nonNegative ? " non-negative" : ""} number.`);
  }
  return value;
}

function isoDate(record, column, sheet, rowNumber) {
  const raw = text(record, column, sheet, rowNumber);
  const dayFirst = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  const normalized = dayFirst
    ? `${dayFirst[3]}-${dayFirst[2].padStart(2, "0")}-${dayFirst[1].padStart(2, "0")}`
    : raw.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized) || Number.isNaN(new Date(`${normalized}T00:00:00Z`).getTime())) {
    throw new WorkbookValidationError(`${sheet} row ${rowNumber}: ${column} must be a valid date.`);
  }
  return normalized;
}

function month(record, column, sheet, rowNumber) {
  const value = text(record, column, sheet, rowNumber);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) {
    throw new WorkbookValidationError(`${sheet} row ${rowNumber}: ${column} must use YYYY-MM format.`);
  }
  return value;
}

function addToMap(map, key, value) {
  map.set(key, (map.get(key) ?? 0) + value);
}

export async function parseConsolidationWorkbook(buffer) {
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer);
  } catch {
    throw new WorkbookValidationError("The file could not be read as an Excel workbook.");
  }

  const sourceRows = {};
  for (const [sheetName, definition] of Object.entries(sheetDefinitions)) {
    sourceRows[sheetName] = readSheet(workbook, sheetName, definition);
  }

  const rates = new Map();
  for (const { rowNumber, record } of sourceRows.FX_Rates) {
    const key = month(record, "month", "FX_Rates", rowNumber);
    const rate = number(record, "nzd_to_aud_rate", "FX_Rates", rowNumber, { positive: true });
    if (!rates.has(key)) rates.set(key, rate);
  }

  const nzTotals = new Map();
  for (const { rowNumber, record } of sourceRows.NZ_Invoices) {
    const tripId = text(record, "trip_id", "NZ_Invoices", rowNumber);
    const invoiceMonth = month(record, "invoice_month", "NZ_Invoices", rowNumber);
    const labour = number(record, "labour_cost", "NZ_Invoices", rowNumber, { blankAsZero: true });
    const other = number(record, "other_expenses", "NZ_Invoices", rowNumber, { blankAsZero: true });
    const total = labour + other;
    const workbookTotal = number(record, "total", "NZ_Invoices", rowNumber, { blankAsZero: true });
    if (Math.abs(total - workbookTotal) > 0.02) {
      throw new WorkbookValidationError(`NZ_Invoices row ${rowNumber}: Total must equal Labour_Cost plus Other_Expenses.`);
    }
    const rate = rates.get(invoiceMonth);
    if (!rate) throw new WorkbookValidationError(`NZ_Invoices row ${rowNumber}: no FX rate exists for ${invoiceMonth}.`);
    addToMap(nzTotals, tripId, total * rate);
  }

  const auTotals = new Map();
  for (const { rowNumber, record } of sourceRows.OZ_Xero_Costs) {
    const tripId = text(record, "trip_id", "OZ_Xero_Costs", rowNumber);
    addToMap(auTotals, tripId, number(record, "amount", "OZ_Xero_Costs", rowNumber));
  }

  const trips = [];
  const tripById = new Map();
  for (const { rowNumber, record } of sourceRows.Trip_Log) {
    const id = text(record, "trip_id", "Trip_Log", rowNumber);
    if (tripById.has(id)) throw new WorkbookValidationError(`Trip_Log row ${rowNumber}: duplicate Trip_ID ${id}.`);
    const startDate = isoDate(record, "start_date", "Trip_Log", rowNumber);
    const endDate = isoDate(record, "end_date", "Trip_Log", rowNumber);
    if (endDate < startDate) throw new WorkbookValidationError(`Trip_Log row ${rowNumber}: End_Date cannot be before Start_Date.`);
    const rate = rates.get(startDate.slice(0, 7));
    if (!rate) throw new WorkbookValidationError(`Trip_Log row ${rowNumber}: no FX rate exists for ${startDate.slice(0, 7)}.`);
    const trip = {
      id,
      farm: text(record, "farm", "Trip_Log", rowNumber),
      startDate,
      endDate,
      batchSize: number(record, "sheds_completed", "Trip_Log", rowNumber, { positive: true }),
      flightCost: number(record, "flight_cost", "Trip_Log", rowNumber, { nonNegative: true }) * rate,
      accommodation: 0,
      allowance: number(record, "food_allowance", "Trip_Log", rowNumber, { nonNegative: true }) * rate,
      nzLabour: nzTotals.get(id) ?? 0,
      auCost: auTotals.get(id) ?? 0,
    };
    if (!Number.isInteger(trip.batchSize)) throw new WorkbookValidationError(`Trip_Log row ${rowNumber}: Sheds_Completed must be a whole number.`);
    trips.push(trip);
    tripById.set(id, trip);
  }

  for (const tripId of new Set([...nzTotals.keys(), ...auTotals.keys()])) {
    if (!tripById.has(tripId)) throw new WorkbookValidationError(`Cost records reference unknown Trip_ID ${tripId}.`);
  }

  const sheds = [];
  const shedIds = new Set();
  const shedCountByTrip = new Map();
  for (const { rowNumber, record } of sourceRows.Shed_Master) {
    const id = text(record, "shed_id", "Shed_Master", rowNumber);
    if (shedIds.has(id)) throw new WorkbookValidationError(`Shed_Master row ${rowNumber}: duplicate Shed_ID ${id}.`);
    const tripId = text(record, "trip_id", "Shed_Master", rowNumber);
    const trip = tripById.get(tripId);
    if (!trip) throw new WorkbookValidationError(`Shed_Master row ${rowNumber}: unknown Trip_ID ${tripId}.`);
    const farm = text(record, "farm", "Shed_Master", rowNumber);
    if (farm !== trip.farm) throw new WorkbookValidationError(`Shed_Master row ${rowNumber}: Farm must match ${tripId} (${trip.farm}).`);
    sheds.push({
      id,
      farm,
      tripId,
      areaSqm: number(record, "area_sqm", "Shed_Master", rowNumber, { positive: true }),
      directCost: number(record, "direct_floor_cost", "Shed_Master", rowNumber, { nonNegative: true }),
      revenue: number(record, "contract_revenue", "Shed_Master", rowNumber, { nonNegative: true }),
      completionDate: isoDate(record, "completion_date", "Shed_Master", rowNumber),
      status: "Complete",
    });
    shedIds.add(id);
    shedCountByTrip.set(tripId, (shedCountByTrip.get(tripId) ?? 0) + 1);
  }

  for (const trip of trips) {
    const actual = shedCountByTrip.get(trip.id) ?? 0;
    if (actual !== trip.batchSize) {
      throw new WorkbookValidationError(`Trip ${trip.id}: Sheds_Completed is ${trip.batchSize}, but Shed_Master contains ${actual}.`);
    }
  }

  const totalCost = sheds.reduce((sum, shed) => {
    const trip = tripById.get(shed.tripId);
    const tripCost = trip.flightCost + trip.allowance + trip.nzLabour + trip.auCost;
    return sum + shed.directCost + tripCost / trip.batchSize;
  }, 0);
  const revenue = sheds.reduce((sum, shed) => sum + shed.revenue, 0);

  return {
    trips,
    sheds,
    sourceRows,
    summary: {
      revenue,
      totalCost,
      margin: revenue - totalCost,
      marginPct: revenue ? (revenue - totalCost) / revenue : 0,
    },
    counts: Object.fromEntries(Object.entries(sourceRows).map(([sheet, rows]) => [sheet, rows.length])),
  };
}
