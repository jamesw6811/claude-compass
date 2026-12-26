// Service area: a ~22 x 16 mile suburban/urban mix around the shop.
// Travel time = road distance / speed(hour, weather) with per-trip noise,
// plus a fixed parking/loading overhead.
import type { Rng } from "../rng.js";

interface Zone {
  name: string;
  x: number;
  y: number;
  r: number;
  weight: number;
  streets: string[];
  zip: string;
}

export interface Place {
  x: number;
  y: number;
}
export const SHOP = { x: 11, y: 8, address: "41 Industrial Pkwy" };

export const ZONES: Zone[] = [
  {
    name: "Millbrook",
    x: 6,
    y: 5,
    r: 2.2,
    weight: 1.3,
    zip: "07401",
    streets: ["Elm St", "Oak Ave", "Cedar Ln", "Birch Rd", "Maple Ct"],
  },
  {
    name: "Harlow",
    x: 15,
    y: 4,
    r: 2.0,
    weight: 1.0,
    zip: "07403",
    streets: ["Main St", "Church St", "Washington Ave", "Park Pl"],
  },
  {
    name: "East Ridge",
    x: 19,
    y: 9,
    r: 2.4,
    weight: 0.9,
    zip: "07405",
    streets: ["Ridge Rd", "Summit Ave", "Highland Dr", "Overlook Ter"],
  },
  {
    name: "Old Town",
    x: 11,
    y: 10,
    r: 1.6,
    weight: 1.5,
    zip: "07407",
    streets: ["Front St", "Water St", "Mill St", "Union Ave", "Grand St"],
  },
  {
    name: "Southgate",
    x: 8,
    y: 13,
    r: 2.3,
    weight: 1.1,
    zip: "07409",
    streets: ["Southgate Blvd", "Pine St", "Willow Way", "Spruce Ct"],
  },
  {
    name: "Lakeview",
    x: 3,
    y: 10,
    r: 2.0,
    weight: 0.7,
    zip: "07411",
    streets: ["Lake Dr", "Shore Rd", "Cove Ln", "Harbor St"],
  },
  {
    name: "Fairmont",
    x: 16,
    y: 13,
    r: 2.1,
    weight: 0.8,
    zip: "07413",
    streets: ["Fairmont Ave", "Chestnut St", "Hawthorne Rd", "Laurel Ave"],
  },
];

const dist = (ax: number, ay: number, bx: number, by: number) => Math.hypot(ax - bx, ay - by);
/** road distance in miles (roads are not straight) */
export const roadMiles = (ax: number, ay: number, bx: number, by: number) => dist(ax, ay, bx, by) * 1.32 + 0.3;

/** average driving speed in mph by hour of day and weather. */
function speedMph(hour: number, dow: number, snow: boolean): number {
  let s = 29;
  const weekday = dow < 5;
  if (weekday && hour >= 7 && hour < 9.5) s = 19;
  else if (weekday && hour >= 15.5 && hour < 18.5) s = 20;
  else if (hour >= 19 || hour < 6) s = 32;
  else if (hour >= 11.5 && hour < 13.5) s = 23; // lunch traffic
  if (snow) s *= 0.68;
  return s;
}

/** minutes to drive between two points starting at `hour`. Deterministic given rng. */
export function travelMinutes(
  rng: Rng,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  hour: number,
  dow: number,
  snow: boolean,
): { minutes: number; miles: number; heldUp?: number } {
  const miles = roadMiles(ax, ay, bx, by);
  const base = (miles / speedMph(hour, dow, snow)) * 60;
  const noisy = base * rng.lognormal(1, 0.22) + 4; // +4 min park / walk / load
  // rarely something on the road holds them up
  const incident = rng.chance(0.04) ? rng.float(10, 35) : 0;
  return {
    minutes: Math.round(noisy + incident),
    miles: Math.round(miles * 10) / 10,
    heldUp: Math.round(incident) || undefined,
  };
}

export function randomPointInZone(rng: Rng, z: Zone): { x: number; y: number } {
  const a = rng.float(0, Math.PI * 2),
    r = z.r * Math.sqrt(rng.next());
  return { x: Math.round((z.x + r * Math.cos(a)) * 100) / 100, y: Math.round((z.y + r * Math.sin(a)) * 100) / 100 };
}
