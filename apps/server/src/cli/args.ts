/**
 * Turns a tool's JSON Schema into command-line flags, so every tool the server
 * lists is a command without a second definition to keep in step.
 */
export interface JsonSchemaLike {
  type?: string | string[];
  properties?: Record<string, JsonSchemaLike>;
  required?: string[];
  items?: JsonSchemaLike;
  enum?: unknown[];
  const?: unknown;
  anyOf?: JsonSchemaLike[];
  description?: string;
}

export class UsageError extends Error {}

/**
 * `dashframe --port 4000` starts a server, as `dashframe serve` does. Both the
 * server and its commands take `--token` and `--project`, so what follows them
 * decides.
 */
export function isServe(args: readonly string[]): boolean {
  const [first = "help"] = args;
  if (/^--(token|project)(=|$)/.test(first)) {
    const rest = args.slice(first.includes("=") ? 1 : 2);
    return rest.length === 0 || isServe(rest);
  }
  return (
    first === "serve" ||
    (first.startsWith("--") &&
      !/^--(help|version|url|input|text)\b/.test(first))
  );
}

export function kebab(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replaceAll("_", "-")
    .toLowerCase();
}

/** The value kind a flag takes. A union of literals is just its literals. */
export function flagKind(schema: JsonSchemaLike): string {
  if (typeof schema.type === "string") return schema.type;
  const literals = schema.enum ?? schema.anyOf?.map((option) => option.const);
  if (literals?.length && literals.every((value) => typeof value === "string"))
    return "string";
  return "json";
}

export function flagChoices(schema: JsonSchemaLike): string[] {
  const literals = schema.enum ?? schema.anyOf?.map((option) => option.const);
  return (literals ?? []).filter(
    (value): value is string => typeof value === "string",
  );
}

/** What JSON a flag takes, such as `{"name": string, "limit"?: integer}`. */
export function jsonShape(schema: JsonSchemaLike): string {
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  const options =
    schema.enum?.map((value) => JSON.stringify(value)) ??
    schema.anyOf?.map(jsonShape);
  if (options) return [...new Set(options)].join(" | ");
  if (schema.type === "array")
    return `[${schema.items ? jsonShape(schema.items) : "…"}, …]`;
  if (schema.properties) {
    const fields = Object.entries(schema.properties).map(
      ([name, field]) =>
        `"${name}"${schema.required?.includes(name) ? "" : "?"}: ${jsonShape(field)}`,
    );
    return `{${fields.join(", ")}}`;
  }
  return [schema.type ?? "any"].flat().join(" | ");
}

function parseJson(text: string, flag: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new UsageError(`${flag} must be valid JSON.`);
  }
}

function parseValue(schema: JsonSchemaLike, raw: string, flag: string) {
  switch (flagKind(schema)) {
    case "string":
      return raw;
    case "integer":
    case "number": {
      const value = Number(raw);
      if (!raw.trim() || !Number.isFinite(value))
        throw new UsageError(`${flag} must be a number.`);
      return value;
    }
    case "boolean":
      if (raw !== "true" && raw !== "false")
        throw new UsageError(`${flag} must be true or false.`);
      return raw === "true";
    default:
      return parseJson(raw, flag);
  }
}

/** One flag's contribution: a repeated list flag collects, others replace. */
function assign(
  input: Record<string, unknown>,
  name: string,
  schema: JsonSchemaLike,
  raw: string,
  flag: string,
  given: Set<string>,
): void {
  const repeated = given.has(name);
  given.add(name);
  if (flagKind(schema) !== "array") {
    if (repeated) throw new UsageError(`${flag} was given twice.`);
    input[name] = parseValue(schema, raw, flag);
    return;
  }
  const added = raw.trimStart().startsWith("[")
    ? parseJson(raw, flag)
    : [parseValue(schema.items ?? {}, raw, flag)];
  const existing = repeated ? (input[name] as unknown[]) : [];
  input[name] = [...existing, ...(added as unknown[])];
}

const flagOf = (name: string) => `--${kebab(name)}`;

/** The value after a flag, and how many arguments it used. */
function flagValue(
  schema: JsonSchemaLike,
  flag: string,
  next: string | undefined,
): { raw: string; used: 0 | 1 } {
  if (flagKind(schema) === "boolean" && next !== "true" && next !== "false")
    return { raw: "true", used: 0 };
  if (next === undefined) throw new UsageError(`${flag} needs a value.`);
  if (next.startsWith("--"))
    throw new UsageError(
      `${flag} needs a value. Write ${flag}=${next} if that is the value.`,
    );
  return { raw: next, used: 1 };
}

/**
 * Reads `--flag value`, `--flag=value` and bare values. Bare values fill the
 * required arguments that no flag set, in schema order. `base` comes from
 * `--input` and flags override it.
 */
export function parseToolArgs(
  schema: JsonSchemaLike,
  args: readonly string[],
  base: Record<string, unknown> = {},
): Record<string, unknown> {
  const properties = schema.properties ?? {};
  const names = new Map(
    Object.keys(properties).map((name) => [flagOf(name), name]),
  );
  const input = { ...base };
  const given = new Set<string>();
  const bare: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (!arg.startsWith("--")) {
      bare.push(arg);
      continue;
    }
    const equals = arg.indexOf("=");
    const flag = equals === -1 ? arg : arg.slice(0, equals);
    const name = names.get(flagOf(flag.slice(2)));
    if (name === undefined) throw new UsageError(`Unknown option ${flag}.`);
    const property = properties[name]!;
    const { raw, used } =
      equals === -1
        ? flagValue(property, flag, args[index + 1])
        : { raw: arg.slice(equals + 1), used: 0 };
    index += used;
    assign(input, name, property, raw, flag, given);
  }
  const open = (schema.required ?? []).filter((name) => !(name in input));
  for (const raw of bare) {
    const name = open.shift();
    if (name === undefined) throw new UsageError(`Unexpected value "${raw}".`);
    assign(input, name, properties[name] ?? {}, raw, flagOf(name), given);
  }
  if (open.length)
    throw new UsageError(`Missing ${open.map(flagOf).join(", ")}.`);
  return input;
}
