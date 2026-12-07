import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";

const lock = JSON.parse(readFileSync(new URL("../lib/mcp/server.lock.json", import.meta.url), "utf8"));
const expected = lock.history.at(-1);
const countyTopics = ["identity", "fabric", "hazards", "economy", "vulnerability", "institutions", "water", "freshness"];
const operationalCodes = new Set(["failed", "timeout", "no_citation", "not_loaded"]);
const nonAbsenceCodes = new Set(["stale", "about_eye"]);
const envelopeKeys = ["error", "code", "category", "retryable", "remediation"];

function hasValue(item) {
  if (item.kind === "about-eye") return false;
  const value = item.value;
  return typeof value === "number" || typeof value === "boolean" || (typeof value === "string" && value.trim().length > 0);
}

// Match the canonical JSON used by the append-only lock in lib/mcp/server.test.ts.
function canonicalJson(value) {
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  if (value !== null && typeof value === "object") {
    return "{" + Object.keys(value).sort().map((key) => JSON.stringify(key) + ":" + canonicalJson(value[key])).join(",") + "}";
  }
  return JSON.stringify(value);
}

/** Check the trusted wire schema and the health of the default Mobile County query. */
export function productionWorldContract({ reply, schema, serverVersion, fips }) {
  const problems = [];
  if (serverVersion !== expected.serverVersion) {
    problems.push(`MCP server version ${serverVersion ?? "missing"} does not match ${expected.serverVersion}`);
  }
  const schemaHash = createHash("sha256").update(canonicalJson(schema ?? null)).digest("hex");
  if (schemaHash !== expected.outputSchemaSha256) {
    problems.push("world_context outputSchema does not match server.lock.json");
    return { problems, coverage: [] };
  }

  if (!reply || typeof reply !== "object" || Array.isArray(reply) || envelopeKeys.some((key) => Object.hasOwn(reply, key))) {
    return { problems: [...problems, "expected a successful world_context object without an error envelope"], coverage: [] };
  }
  const validate = new AjvJsonSchemaValidator().getValidator(schema);
  const result = validate(reply);
  if (!result.valid) {
    return { problems: [...problems, `world_context does not satisfy outputSchema: ${result.errorMessage}`], coverage: [] };
  }

  if (reply.schemaVersion !== lock.schemaVersion) problems.push(`world_context schemaVersion must be ${lock.schemaVersion}`);
  if (reply.place.kind !== "county" || reply.place.countyFips !== fips) problems.push(`expected county FIPS ${fips}`);
  const identity = reply.topics.identity.items;
  if (!identity.some((item) => item.sourceId === "census-tigerweb" && item.fact === "county" && item.code === fips && typeof item.value === "string" && item.value.trim())) {
    problems.push(`missing sourced Census county identity for ${fips}`);
  }

  const coverage = [];
  const replyCodes = new Set((reply.coverageStatus?.basis ?? []).map((entry) => entry.code));
  const unexplainedEmptyTopics = [];
  const requiredTopics = new Set(countyTopics);
  for (const name of requiredTopics) {
    if (!Object.hasOwn(reply.topics, name)) problems.push(`missing topic ${name}`);
  }
  let hasSourcedData = false;
  for (const [name, topic] of Object.entries(reply.topics)) {
    if (!requiredTopics.has(name)) problems.push(`unexpected topic ${name}`);
    const missingCodes = (topic.missing ?? []).map((entry) => entry.code);
    const basisCodes = new Set((topic.coverageStatus?.basis ?? []).map((entry) => entry.code));
    for (const code of new Set(missingCodes)) {
      if (!basisCodes.has(code)) problems.push(`topic ${name} coverage basis omits missing code ${code}`);
    }
    const codes = new Set([...missingCodes, ...basisCodes]);
    if (codes.size) coverage.push(`${name} (${[...codes].join(", ")})`);
    for (const code of codes) {
      if (operationalCodes.has(code)) problems.push(`topic ${name} reports ${code}`);
    }
    const explained = [...codes].some((code) => !nonAbsenceCodes.has(code));
    if (!topic.items.length && !explained) unexplainedEmptyTopics.push(name);
    // The identity and release calendar can both answer while all substantive sources fail.
    if (name !== "identity" && name !== "freshness" && topic.items.some(hasValue)) {
      hasSourcedData = true;
    }
  }
  if (!hasSourcedData) problems.push("no substantive sourced data outside county identity and release calendar");

  const droppedItems = reply.truncated?.droppedItems;
  const explainedCap = replyCodes.has("cut_by_byte_cap") && Number.isInteger(droppedItems) && droppedItems >= unexplainedEmptyTopics.length;
  if (!explainedCap) {
    for (const name of unexplainedEmptyTopics) problems.push(`topic ${name} is empty without a coverage explanation`);
  }

  if (replyCodes.size) coverage.push(`reply (${[...replyCodes].join(", ")})`);
  for (const code of replyCodes) {
    if (operationalCodes.has(code)) problems.push(`reply coverage reports ${code}`);
  }
  if (Object.values(reply.topics).some((topic) => topic.coverageStatus) && !reply.coverageStatus) {
    problems.push("partial topic coverage lacks reply coverageStatus");
  }
  return { problems, coverage };
}
