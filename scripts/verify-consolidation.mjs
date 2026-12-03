import { readFile } from "node:fs/promises";
import { parseConsolidationWorkbook } from "../backend/consolidation-workbook.mjs";

const file = process.argv[2] ?? new URL("../sample-data/Chicken_Shed_Consolidation.xlsx", import.meta.url);
const model = await parseConsolidationWorkbook(await readFile(file));
console.log(JSON.stringify({ counts: model.counts, summary: model.summary, trips: model.trips.length, sheds: model.sheds.length }, null, 2));
