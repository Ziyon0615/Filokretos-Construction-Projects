export type FarmName =
  | "Meriki Farm 2"
  | "Springdale Farm 1"
  | "Springdale Farm 2"
  | "Quarry Farm";

export type Trip = {
  id: string;
  farm: FarmName;
  startDate: string;
  endDate: string;
  batchSize: number;
  flightCost: number;
  accommodation: number;
  allowance: number;
  nzLabour: number;
  auCost: number;
};

export type Shed = {
  id: string;
  farm: FarmName;
  tripId: string;
  areaSqm: number;
  directCost: number;
  revenue: number;
  completionDate: string;
  status: "Complete";
};

export const trips: Trip[] = [];
export const sheds: Shed[] = [];

export function tripCost(trip: Trip) {
  return trip.flightCost + trip.allowance + trip.nzLabour + trip.auCost;
}

export function allocatedTripCost(trip: Trip) {
  return tripCost(trip) / trip.batchSize;
}

export function shedEconomics(shed: Shed, tripRecords: Trip[] = trips) {
  const trip = tripRecords.find((item) => item.id === shed.tripId);
  const logistics = trip ? allocatedTripCost(trip) : 0;
  const totalCost = shed.directCost + logistics;
  const margin = shed.revenue - totalCost;
  const marginPct = shed.revenue ? (margin / shed.revenue) * 100 : 0;

  return { logistics, totalCost, margin, marginPct };
}
