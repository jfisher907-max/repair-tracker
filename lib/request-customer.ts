import type { ServiceLine } from './service-line'

// Turning a website request into a customer (2026-12-24). Two jobs, both plain
// functions: find the customer who may already be on file, and read what can be
// read out of the one free-text "vehicle" box. Everything here only PREFILLS a
// form Jake looks at before saving, so when the words are unclear the answer is
// a blank field, never a guess.

interface Contact {
  name: string
  phone: string | null
  email: string | null
}

const digitsOf = (s: string | null) => (s ?? '').replace(/\D/g, '')

/** The same phone however it was typed: "(907) 555-0100", "+1 907 555 0100",
 *  or the bare seven digits a local leaves off the area code from. */
export function samePhone(a: string | null, b: string | null): boolean {
  const x = digitsOf(a)
  const y = digitsOf(b)
  const n = Math.min(x.length, y.length)
  if (n < 7) return false
  const take = n >= 10 ? 10 : 7
  return x.slice(-take) === y.slice(-take)
}

const plain = (s: string | null) => (s ?? '').trim().toLowerCase().replace(/\s+/g, ' ')

/** Customers with this request's phone or email. The form requires one of the
 *  two, so this is the test for "already a customer". */
export function contactMatches<C extends Contact>(request: Contact, customers: C[]): C[] {
  const email = plain(request.email)
  return customers.filter(
    (c) => samePhone(request.phone, c.phone) || (email !== '' && email === plain(c.email)),
  )
}

/** Customers who share only the name. Could be the same person with a new
 *  number, could be someone else: worth saying, not worth blocking. */
export function nameMatches<C extends Contact>(request: Contact, customers: C[]): C[] {
  const name = plain(request.name)
  return name === '' ? [] : customers.filter((c) => plain(c.name) === name)
}

// Spelled the way the VIN and make lookups spell them (api/vehicle-data), so a
// prefilled make finds its models. Two-word makes come first.
const CAR_MAKES: [string, string][] = [
  ['Land Rover', 'land rover|range rover'],
  ['Alfa Romeo', 'alfa romeo'],
  ['Mercedes-Benz', 'mercedes[- ]benz|mercedes'],
  ['Chevrolet', 'chevrolet|chevy'],
  ['Volkswagen', 'volkswagen|vw'],
  ...[
    'Acura', 'Audi', 'BMW', 'Buick', 'Cadillac', 'Chrysler', 'Dodge', 'Fiat', 'Ford', 'Genesis', 'GMC', 'Honda',
    'Hummer', 'Hyundai', 'Infiniti', 'Isuzu', 'Jaguar', 'Jeep', 'Kia', 'Lexus', 'Lincoln', 'Mazda', 'Mercury', 'Mini',
    'Mitsubishi', 'Nissan', 'Oldsmobile', 'Plymouth', 'Pontiac', 'Porsche', 'RAM', 'Rivian', 'Saab', 'Saturn', 'Scion',
    'Subaru', 'Suzuki', 'Tesla', 'Toyota', 'Volvo',
  ].map((m): [string, string] => [m, m.toLowerCase()]),
]

const AIRCRAFT_MAKES: [string, string][] = [
  ['de Havilland', 'de ?havilland'],
  ['Beechcraft', 'beechcraft|beech'],
  ...[
    'Aeronca', 'Airbus', 'Bell', 'Bellanca', 'Boeing', 'Bombardier', 'Cessna', 'Cirrus', 'Daher', 'Dassault', 'Diamond',
    'Embraer', 'Grumman', 'Gulfstream', 'Hawker', 'Learjet', 'Maule', 'Mooney', 'Pilatus', 'Piper', 'Robinson', 'Sikorsky',
    'Socata', 'Stinson', 'Taylorcraft',
  ].map((m): [string, string] => [m, m.toLowerCase()]),
]

/** A US tail number (N and up to five characters) or a Canadian one. */
const TAIL = new RegExp('(?:^|[^a-z0-9-])(n[1-9](?:\\d{0,4}|\\d{0,3}[a-hj-np-z]|\\d{0,2}[a-hj-np-z]{2})|c-?[fgi][a-z]{3})(?![a-z0-9-])', 'i')

export interface ParsedVehicle {
  year: string
  make: string
  model: string
  registration: string
}

/**
 * "2014 Subaru Outback" → year, make, model. "Cessna 172K N46722" → make, model
 * and tail number. The rest of the words go to the model only once a year, make
 * or tail number has shown this IS a vehicle: people also type "Inquiry" in the
 * box, and that must not become a model.
 */
export function parseVehicleText(text: string, line: ServiceLine, thisYear = new Date().getFullYear()): ParsedVehicle {
  const out: ParsedVehicle = { year: '', make: '', model: '', registration: '' }
  let rest = ` ${text.replace(/[,;]+/g, ' ').replace(/\s+/g, ' ').trim()} `
  const aircraft = line === 'aviation'

  if (aircraft) {
    const tail = rest.match(TAIL)
    if (tail) {
      out.registration = tail[1].toUpperCase()
      rest = rest.replace(tail[1], ' ')
    }
  }

  // A model year from 1950 to next year. On an aircraft only as the first word:
  // some models are themselves four digits.
  const years = [...rest.matchAll(aircraft ? /^\s*(\d{4})(?=\s)/g : /(?<=\s)(\d{4})(?=\s)/g)]
  const year = years.find((m) => Number(m[1]) >= 1950 && Number(m[1]) <= thisYear + 1)
  if (year) {
    out.year = year[1]
    rest = rest.slice(0, year.index) + ' ' + rest.slice(year.index + year[0].length)
  }

  for (const [make, pattern] of aircraft ? AIRCRAFT_MAKES : CAR_MAKES) {
    const hit = rest.match(new RegExp(`(?<=\\s)(?:${pattern})(?=\\s)`, 'i'))
    if (!hit || hit.index == null) continue
    out.make = make
    // "Range Rover" names the model as well as saying who made it.
    if (!/^range/i.test(hit[0])) rest = rest.slice(0, hit.index) + ' ' + rest.slice(hit.index + hit[0].length)
    break
  }

  if (out.year || out.make || out.registration) out.model = rest.replace(/\s+/g, ' ').trim()
  return out
}
