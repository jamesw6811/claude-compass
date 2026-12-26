// Synthetic customer population (truth) plus the messy CRM records a real
// shop accumulates: duplicates, inconsistent phone formats, stale addresses,
// free-text notes.
import { Rng, RngFactory } from "../rng.js";
import { ROSTER } from "../config.js";
import { ZONES, randomPointInZone } from "./geo.js";
import type { CustomerTruth } from "../types.js";

const FIRST = [
  "James",
  "Mary",
  "Robert",
  "Patricia",
  "John",
  "Jennifer",
  "Michael",
  "Linda",
  "David",
  "Elizabeth",
  "William",
  "Barbara",
  "Richard",
  "Susan",
  "Joseph",
  "Jessica",
  "Thomas",
  "Sarah",
  "Chris",
  "Karen",
  "Daniel",
  "Lisa",
  "Matthew",
  "Nancy",
  "Anthony",
  "Betty",
  "Mark",
  "Sandra",
  "Steven",
  "Ashley",
  "Paul",
  "Emily",
  "Andrew",
  "Donna",
  "Joshua",
  "Michelle",
  "Kenji",
  "Aisha",
  "Wei",
  "Fatima",
  "Carlos",
  "Sofia",
  "Raj",
  "Ana",
  "Dmitri",
  "Nia",
  "Omar",
  "Grace",
  "Hector",
  "Mei",
];
const LAST = [
  "Smith",
  "Johnson",
  "Williams",
  "Brown",
  "Jones",
  "Garcia",
  "Miller",
  "Davis",
  "Rodriguez",
  "Martinez",
  "Hernandez",
  "Lopez",
  "Gonzalez",
  "Wilson",
  "Anderson",
  "Thomas",
  "Taylor",
  "Moore",
  "Jackson",
  "Martin",
  "Lee",
  "Perez",
  "Thompson",
  "White",
  "Harris",
  "Sanchez",
  "Clark",
  "Ramirez",
  "Lewis",
  "Robinson",
  "Walker",
  "Young",
  "Allen",
  "King",
  "Wright",
  "Scott",
  "Torres",
  "Nguyen",
  "Hill",
  "Flores",
  "Green",
  "Adams",
  "Nelson",
  "Baker",
  "Hall",
  "Rivera",
  "Campbell",
  "Mitchell",
  "Carter",
  "Roberts",
  "O'Brien",
  "Kowalczyk",
  "Patel",
  "Cohen",
  "Murphy",
  "Rossi",
  "Kim",
  "Okonkwo",
  "Schmidt",
  "Novak",
];

export const PM_ID = "CUST-PM";

function phoneDigits(rng: Rng): string {
  return `201${rng.int(200, 989)}${String(rng.int(0, 9999)).padStart(4, "0")}`;
}
export const formatPhone = (digits: string) => `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
export function formatPhoneMessy(rng: Rng, digits: string): string {
  const a = digits.slice(0, 3),
    b = digits.slice(3, 6),
    c = digits.slice(6);
  return rng.pick([
    `(${a}) ${b}-${c}`,
    `${a}-${b}-${c}`,
    `${a}.${b}.${c}`,
    `${a}${b}${c}`,
    `+1 ${a} ${b} ${c}`,
    `${b}-${c}`,
  ]);
}
export function typo(rng: Rng, s: string): string {
  if (s.length < 4) return s;
  const i = rng.int(1, s.length - 2);
  const op = rng.int(0, 2);
  if (op === 0) return s.slice(0, i) + s[i + 1] + s[i] + s.slice(i + 2); // swap
  if (op === 1) return s.slice(0, i) + s.slice(i + 1); // drop
  return s.slice(0, i) + s[i] + s.slice(i); // double
}

/** Customers who take a few more draws, which decide nothing. They keep the town the way its problems were tuned for. */
const MORE_DRAWS = new WeakSet<CustomerTruth>();
export function generateCustomers(rf: RngFactory, n = 2600): CustomerTruth[] {
  const rng = rf.stream("customers");
  const out: CustomerTruth[] = [];
  const zw = ZONES.map(z => ({ item: z, w: z.weight }));
  for (let i = 0; i < n; i++) {
    const z = rng.weighted(zw);
    const p = randomPointInZone(rng, z);
    const first = rng.pick(FIRST),
      last = rng.pick(LAST);
    const kindRoll = rng.next();
    const kind = kindRoll < 0.74 ? "homeowner" : kindRoll < 0.9 ? "renter" : "landlord";
    const phone = phoneDigits(rng),
      more = rng.chance(0.7);
    if (more) {
      rng.next();
      rng.next();
    }
    const c: CustomerTruth = {
      id: `C${String(10001 + i)}`,
      name: `${first} ${last}`,
      phone,
      address: `${rng.int(3, 1499)} ${rng.pick(z.streets)}, ${z.name} ${z.zip}`,
      zone: z.name,
      x: p.x,
      y: p.y,
      kind,
      units: kind === "landlord" ? rng.int(2, 6) : 1,
      priceSensitivity: Math.min(1, Math.max(0, rng.normal(0.5, 0.2))),
      patience: Math.min(1, Math.max(0, rng.normal(0.5, 0.2))),
      loyalty: Math.min(1, Math.max(0, rng.normal(0.55, 0.2))),
      houseAge: rng.int(5, 110),
      waterHeaterAge: rng.int(0, 18),
    };
    if (more) MORE_DRAWS.add(c);
    out.push(c);
  }
  // people whose old neighbors ask for them by name: ~45 customers, mostly where they grew up
  for (const p of ROSTER.filter(r => r.friendsIn)) {
    const sg = out.filter(c => c.zone === p.friendsIn);
    for (let i = 0; i < 45 && i < sg.length; i++) sg[Math.floor(rng.next() * sg.length)].friendOf = p.id;
  }
  // Property manager (P5)
  const old = ZONES.find(z => z.name === "Old Town")!;
  const p = randomPointInZone(rng, old);
  out.push({
    id: PM_ID,
    name: "Halsey Property Management (Renee Halsey)",
    phone: "2015550144",
    address: "120 Union Ave (office); 14 units across Old Town & Harlow",
    zone: "Old Town",
    x: p.x,
    y: p.y,
    kind: "property_manager",
    units: 14,
    priceSensitivity: 0.6,
    patience: 0.3,
    loyalty: 0.45,
    houseAge: 80,
    waterHeaterAge: 11,
  });
  return out;
}

interface CrmCustomerSeed {
  truthId: string;
  record: {
    name: string;
    phone: string;
    address: string;
    notes: string;
    tags: string[];
    createdAt: string;
  };
}

/** The existing CRM, imported over the years from paper + QuickBooks. Messy on purpose. */
export function seedCrm(rf: RngFactory, customers: CustomerTruth[]): CrmCustomerSeed[] {
  const rng = rf.stream("crm-seed");
  const out: CrmCustomerSeed[] = [];
  const NOTES = [
    "",
    "",
    "",
    "dog in yard",
    "gate code 4471",
    "pays by check",
    "call before arriving",
    "old cast iron stack",
    "basement access thru bulkhead",
    "sr citizen discount??",
    "slow to pay",
    "nice lady, offers coffee",
    "watch out for low ceiling",
    "pls use side door",
    "wh in crawlspace",
  ];
  for (const c of customers) {
    if (c.id !== PM_ID && !rng.chance(0.55)) continue; // ~55% are past customers
    const name = rng.chance(0.08)
        ? typo(rng, c.name)
        : rng.chance(0.1)
          ? c.name.split(" ").reverse().join(", ")
          : c.name,
      phone = formatPhoneMessy(rng, c.phone);
    if (MORE_DRAWS.has(c) || c.id === PM_ID) rng.next();
    const rec = {
      name,
      phone,
      address: rng.chance(0.07) ? `${rng.int(3, 1499)} ${c.address.split(" ").slice(1).join(" ")}` : c.address, // stale address
      notes: rng.pick(NOTES),
      tags: c.kind === "landlord" || c.kind === "property_manager" ? ["landlord"] : [],
      createdAt: `20${rng.int(12, 26)}-${String(rng.int(1, 12)).padStart(2, "0")}-${String(rng.int(1, 28)).padStart(2, "0")}`,
    };
    out.push({ truthId: c.id, record: rec });
    if (rng.chance(0.06)) {
      // duplicate record created on a later call
      out.push({
        truthId: c.id,
        record: {
          ...rec,
          name: typo(rng, c.name),
          phone: formatPhoneMessy(rng, c.phone),
          notes: "",
          createdAt: `20${rng.int(20, 26)}-0${rng.int(1, 9)}-1${rng.int(0, 9)}`,
        },
      });
    }
  }
  return out;
}

const level = (v: number, low: string, mid: string, high: string) => (v < 0.35 ? low : v > 0.65 ? high : mid);
export const customerPersona = (c: CustomerTruth) =>
  `${c.name}, a ${c.kind.replace("_", " ")} in ${c.zone}. ${level(c.priceSensitivity, "Doesn't fuss over prices.", "Likes a fair price.", "Watches every dollar.")} ${level(c.patience, "Hates waiting.", "Reasonably patient.", "Easygoing about waiting.")} ${level(c.loyalty, "Not attached to this company.", "Has no strong feelings about this company.", "Likes this company and tends to stick with it.")}`;

export const digits = (s: string) => s.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
