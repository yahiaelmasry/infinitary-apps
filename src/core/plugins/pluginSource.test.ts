import { describe, expect, it } from "vitest";
import { type NpmPackEntry, PluginSourceError, parseNpmPackOutput } from "./pluginSource";

/**
 * Formal verification bounded check for `parseNpmPackOutput`.
 *
 * Rule (from the task goal and docs/managed-policy.md, "Install sources"):
 * For any `npm pack --json` stdout, the installer accepts only a single valid
 * package entry in npm 11's one-element array format or npm 12's single-key
 * package-named object format (where the key equals `name`), preserving
 * `name`, `version`, `filename` and `integrity`, and enforcing the policy
 * package-name match when a registry is required; any empty, multi-entry,
 * mismatched-key, malformed, path-escaping, bad-integrity or wrong-package
 * payload is refused.
 *
 * Fixture: realistic npm 11 array and npm 12 package-keyed JSON payloads
 * including `files` arrays (whose `[` broke naive bracket slicing on npm 12).
 */

type WireFormat = "npm11-array" | "npm12-keyed";

const PACKAGES: readonly {
  name: string;
  version: string;
  filename: string;
  integrity: string;
  otherSpec: string;
}[] = [
  {
    name: "@acme/token-meter",
    version: "2.0.0",
    filename: "acme-token-meter-2.0.0.tgz",
    integrity:
      "sha512-gLLjZvWyPAsZl/o6oBZ4fsy+LZ/P8P5I7gXdnL9TIYbc8GXEZY/Gs/scKazkXwY4lUJIsURN/24V40KbrZlrLg==",
    otherSpec: "@acme/other-meter@2.0.0",
  },
  {
    name: "studio-workflows",
    version: "1.0.0",
    filename: "studio-workflows-1.0.0.tgz",
    integrity:
      "sha512-dFPlIbiWe56LIhr7V/SsTAEWeJGuXb8tBgb64Pj7RTmTwAiVth1SunOTBdCnM4EEzMyegUwYpBH+PIp6NcN5CQ==",
    otherSpec: "other-workflows@1.0.0",
  },
];

const PREFIXES: readonly { label: string; text: string }[] = [
  { label: "clean", text: "" },
  { label: "npm notices", text: "npm notice\nnpm notice New minor version available\n" },
  {
    label: "bracket-and-brace warning",
    text: "[WARN] Failed to replace env in config: {GITHUB_NPM_TOKEN}\n",
  },
];

const POLICY_REGISTRY = "https://registry.npmjs.org/";

function rawRecord(
  pkg: (typeof PACKAGES)[number],
  withIntegrity: boolean,
): Record<string, unknown> {
  return {
    id: `${pkg.name}@${pkg.version}`,
    name: pkg.name,
    version: pkg.version,
    size: 144,
    unpackedSize: 46,
    shasum: "446db128986395ce891b89e267b107a02221b4e8",
    ...(withIntegrity ? { integrity: pkg.integrity } : {}),
    filename: pkg.filename,
    files: [{ path: "package.json", size: 46, mode: 420 }],
    entryCount: 1,
    bundled: [],
  };
}

function encode(format: WireFormat, record: Record<string, unknown>): string {
  const key = typeof record.name === "string" ? record.name : "pkg";
  return JSON.stringify(format === "npm11-array" ? [record] : { [key]: record }, null, 2);
}

describe("parseNpmPackOutput", () => {
  it("accepts npm 11 arrays and npm 12 package-keyed objects across prefixes, package kinds, integrity and registry policy", () => {
    const formats: readonly WireFormat[] = ["npm11-array", "npm12-keyed"];
    let checked = 0;

    for (const format of formats) {
      for (const prefix of PREFIXES) {
        for (const pkg of PACKAGES) {
          for (const withIntegrity of [true, false]) {
            const stdout = `${prefix.text}${encode(format, rawRecord(pkg, withIntegrity))}\n`;
            const expected: NpmPackEntry = {
              name: pkg.name,
              version: pkg.version,
              filename: pkg.filename,
              ...(withIntegrity ? { integrity: pkg.integrity } : {}),
            };

            // No policy registry: arbitrary local path or package spec is accepted.
            const localSpec = `/tmp/sources/${pkg.name.replace("/", "-")}`;
            expect(
              parseNpmPackOutput(stdout, localSpec),
              `${format} | ${prefix.label} | ${pkg.name} | integrity=${withIntegrity} | no-registry`,
            ).toEqual(expected);
            checked++;

            // Policy registry with matching package spec (bare and versioned): accepted.
            for (const matchingSpec of [pkg.name, `${pkg.name}@${pkg.version}`]) {
              expect(
                parseNpmPackOutput(stdout, matchingSpec, POLICY_REGISTRY),
                `${format} | ${prefix.label} | ${matchingSpec} | integrity=${withIntegrity} | registry-match`,
              ).toEqual(expected);
              checked++;
            }

            // Policy registry with a different package spec: refused.
            expect(
              () => parseNpmPackOutput(stdout, pkg.otherSpec, POLICY_REGISTRY),
              `${format} | ${prefix.label} | ${pkg.otherSpec} | integrity=${withIntegrity} | registry-mismatch`,
            ).toThrow(
              new PluginSourceError(
                `npm fetched ${pkg.name} for ${pkg.otherSpec}, which is not the package named.`,
              ),
            );
            checked++;
          }
        }
      }
    }

    expect(checked).toBe(96);
  });

  it("refuses malformed, empty, multi-entry, mismatched-key and truncated outputs", () => {
    const [scoped, unscoped] = PACKAGES;
    if (!scoped || !unscoped) throw new Error("Fixture packages missing");
    const scopedRec = rawRecord(scoped, true);
    const unscopedRec = rawRecord(unscoped, true);

    const invalidPayloads: readonly [string, string][] = [
      ["empty stdout", ""],
      ["whitespace only", "   \n\t  "],
      ["plain non-JSON text", "npm error code E404\nnpm error 404 Not Found\n"],
      ["top-level null", "null"],
      ["top-level string", '"@acme/token-meter"'],
      ["top-level number", "42"],
      ["top-level boolean", "true"],
      ["empty npm 11 array", "[]"],
      ["empty npm 12 object", "{}"],
      ["multi-element npm 11 array", JSON.stringify([scopedRec, unscopedRec])],
      [
        "multi-key npm 12 object",
        JSON.stringify({ [scoped.name]: scopedRec, [unscoped.name]: unscopedRec }),
      ],
      ["bare entry object without package key", JSON.stringify(scopedRec)],
      ["npm 12 mismatched outer key", JSON.stringify({ "other-pkg": scopedRec })],
      [
        "npm error JSON envelope",
        JSON.stringify({ error: { code: "E404", summary: "Not found", detail: "" } }),
      ],
      ["npm 11 null element", "[null]"],
      ["npm 11 primitive element", '["@acme/token-meter"]'],
      ["npm 11 nested array element", "[[]]"],
      ["npm 12 null value", JSON.stringify({ [scoped.name]: null })],
      ["npm 12 array value", JSON.stringify({ [scoped.name]: [] })],
      ["npm 12 primitive value", JSON.stringify({ [scoped.name]: "bad" })],
      [
        "truncated outer object containing an indented valid package object",
        `{\n  "outer": [\n  ${JSON.stringify({ [scoped.name]: scopedRec })}\n`,
      ],
    ];

    for (const [label, payload] of invalidPayloads) {
      expect(() => parseNpmPackOutput(payload, scoped.name), label).toThrow(
        new PluginSourceError(`Could not read what npm fetched for ${scoped.name}.`),
      );
    }
  });

  it("refuses invalid required fields, path-escaping filenames and malformed integrity in both formats", () => {
    const [scoped] = PACKAGES;
    if (!scoped) throw new Error("Fixture package missing");
    const base = rawRecord(scoped, true);

    const badFields: readonly [string, Record<string, unknown>][] = [
      ["missing name", { ...base, name: undefined }],
      ["empty name", { ...base, name: "" }],
      ["whitespace in name", { ...base, name: "@acme/token meter" }],
      ["non-string name", { ...base, name: 123 }],
      ["missing version", { ...base, version: undefined }],
      ["empty version", { ...base, version: "" }],
      ["whitespace in version", { ...base, version: "2.0.0 beta" }],
      ["non-string version", { ...base, version: 2 }],
      ["missing filename", { ...base, filename: undefined }],
      ["empty filename", { ...base, filename: "" }],
      ["non-string filename", { ...base, filename: 99 }],
      ["dot filename", { ...base, filename: "." }],
      ["parent-dir filename", { ...base, filename: ".." }],
      ["posix path separator in filename", { ...base, filename: "../escape.tgz" }],
      ["nested posix path in filename", { ...base, filename: "sub/acme-token-meter-2.0.0.tgz" }],
      ["windows path separator in filename", { ...base, filename: "..\\escape.tgz" }],
      ["null byte in filename", { ...base, filename: "acme.tgz\0evil" }],
      ["empty integrity string", { ...base, integrity: "" }],
      ["whitespace-only integrity string", { ...base, integrity: "   " }],
      ["non-string integrity object", { ...base, integrity: { sha512: ["abc"] } }],
      ["null integrity", { ...base, integrity: null }],
    ];

    for (const format of ["npm11-array", "npm12-keyed"] as const) {
      for (const [label, record] of badFields) {
        const key = typeof record.name === "string" ? record.name : scoped.name;
        const payload = JSON.stringify(format === "npm11-array" ? [record] : { [key]: record });
        expect(() => parseNpmPackOutput(payload, scoped.name), `${format} | ${label}`).toThrow(
          new PluginSourceError(`Could not read what npm fetched for ${scoped.name}.`),
        );
      }
    }
  });
});
