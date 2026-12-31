// The small subset of the MongoDB driver that the server uses, so the security tests run without a database.
// Set TEST_MONGODB_URI to run the same tests against a real server instead.
import type { Db } from 'mongodb';
type Doc = Record<string, any>;
const unique: Record<string, string[]> = { workspaces: ['roomId'], footages: ['footageId'], chunks: ['footageId', 'n'], frames: ['footageId', 'n'], limits: ['bucket'], quota: ['key'], maps_cache: ['key'] };
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
const value = (item: any) => item instanceof Date ? item.getTime() : item;
function test(actual: any, condition: any): boolean {
  if (!condition || Object.getPrototypeOf(condition) !== Object.prototype) return value(actual) === value(condition);
  return Object.entries(condition).every(([operator, wanted]: [string, any]) => {
    if (operator === '$exists') return (actual !== undefined) === wanted;
    if (operator === '$not') return !test(actual, wanted);
    if (operator === '$nin') return !wanted.includes(actual);
    if (actual === undefined) return false;
    if (operator === '$lt') return value(actual) < value(wanted);
    if (operator === '$lte') return value(actual) <= value(wanted);
    if (operator === '$gt') return value(actual) > value(wanted);
    if (operator === '$gte') return value(actual) >= value(wanted);
    throw new Error('Unsupported operator ' + operator);
  });
}
const matches = (doc: Doc, filter: Doc): boolean => Object.entries(filter).every(([key, condition]) => key === '$or' ? condition.some((item: Doc) => matches(doc, item)) : test(doc[key], condition));
function read(item: any): any {
  if (Buffer.isBuffer(item)) return { buffer: Buffer.from(item) };
  if (item instanceof Date) return new Date(item);
  if (Array.isArray(item)) return item.map(read);
  if (item && typeof item === 'object') return Object.fromEntries(Object.entries(item).map(([key, entry]) => [key, read(entry)]));
  return item;
}
// { a: 1 } keeps only a, { a: 0 } leaves out a.
function pick(doc: Doc, fields: Doc) {
  const wanted = Object.values(fields).some(Boolean);
  return Object.keys(fields).length ? Object.fromEntries(Object.entries(doc).filter(([key]) => wanted ? fields[key] : !(key in fields))) : doc;
}
function apply(doc: Doc, update: Doc) {
  for (const [key, amount] of Object.entries<number>(update.$inc || {})) doc[key] = (doc[key] || 0) + amount;
  Object.assign(doc, update.$set || {});
  for (const key of Object.keys(update.$unset || {})) delete doc[key];
}
function collection(name: string, rows: Doc[]) {
  const find = (filter: Doc) => rows.find(row => matches(row, filter));
  const insert = (doc: Doc) => {
    const keys = unique[name];
    if (keys && rows.some(row => keys.every(key => row[key] === doc[key]))) throw Object.assign(new Error('E11000'), { code: 11000 });
    rows.push({ ...doc });
  };
  const upsert = (filter: Doc, update: Doc) => {
    const equal = Object.fromEntries(Object.entries(filter).filter(([key, item]) => key !== '$or' && (!item || Object.getPrototypeOf(item) !== Object.prototype)));
    const doc: Doc = { ...equal, ...(update.$setOnInsert || {}) };
    apply(doc, update); insert(doc); return doc;
  };
  const change = (filter: Doc, update: Doc, options: Doc) => {
    const row = find(filter);
    if (row) apply(row, update); else if (options.upsert) return { row: upsert(filter, update), matchedCount: 0 };
    return { row, matchedCount: row ? 1 : 0 };
  };
  const remove = (filter: Doc, many: boolean) => {
    let deletedCount = 0;
    for (let i = rows.length - 1; i >= 0; i--) if (matches(rows[i], filter)) { rows.splice(i, 1); deletedCount++; if (!many) break; }
    return { deletedCount };
  };
  const cursor = (items: Doc[]) => ({
    project: (fields: Doc) => cursor(items.map(item => pick(item, fields))),
    sort: (order: Doc) => { const [[key, direction]] = Object.entries(order); return cursor([...items].sort((a, b) => (value(a[key]) - value(b[key])) * (direction as number))); },
    limit: (count: number) => cursor(items.slice(0, count)),
    toArray: async () => { await tick(); return items.map(read); },
  });
  return {
    findOne: async (filter: Doc, options: Doc = {}) => { await tick(); const row = find(filter); return row ? read(pick(row, options.projection || {})) : null; },
    find: (filter: Doc) => cursor(rows.filter(row => matches(row, filter))),
    distinct: async (key: string, filter: Doc) => { await tick(); return [...new Set(rows.filter(row => matches(row, filter)).map(row => row[key]))]; },
    countDocuments: async (filter: Doc) => { await tick(); return rows.filter(row => matches(row, filter)).length; },
    insertOne: async (doc: Doc) => { await tick(); insert(doc); return {}; },
    updateOne: async (filter: Doc, update: Doc, options: Doc = {}) => { await tick(); return { matchedCount: change(filter, update, options).matchedCount }; },
    // Like the driver, answers with the document as it was before the update unless asked for the new one.
    findOneAndUpdate: async (filter: Doc, update: Doc, options: Doc = {}) => { await tick(); const old = find(filter), before = old ? read(old) : null; const { row } = change(filter, update, options); const answer = options.returnDocument === 'after' ? read(row) : before; return answer && pick(answer, options.projection || {}); },
    findOneAndDelete: async (filter: Doc) => { await tick(); const row = find(filter); if (!row) return null; rows.splice(rows.indexOf(row), 1); return read(row); },
    deleteOne: async (filter: Doc) => { await tick(); return remove(filter, false); },
    deleteMany: async (filter: Doc) => { await tick(); return remove(filter, true); },
    bulkWrite: async (operations: Doc[]) => { for (const { updateOne: item } of operations) { await tick(); change(item.filter, item.update, item); } return {}; },
    aggregate: ([{ $match }, { $group }]: Doc[]) => {
      const found = rows.filter(row => matches(row, $match));
      const sum = (rule: any) => found.reduce((total, row) => total + (rule === 1 ? 1 : typeof rule === 'string' ? row[rule.slice(1)] || 0 : row[rule.$binarySize.slice(1)].length), 0);
      return cursor(found.length ? [Object.fromEntries(Object.entries<any>($group).map(([key, rule]) => [key, key === '_id' ? rule : sum(rule.$sum)]))] : []);
    },
  };
}
export function memoryDb(): Db {
  const data = new Map<string, Doc[]>();
  return { collection: (name: string) => { if (!data.has(name)) data.set(name, []); return collection(name, data.get(name)!); } } as unknown as Db;
}
