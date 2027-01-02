import { describe, expect, it } from "vite-plus/test";
import type { StringAnalysis } from "./column-analysis";
import { isFieldRestricted } from "./field";
import {
  suggestSensitivityFromAnalysis,
  suggestSensitivityFromName,
  suggestSensitivityFromValues,
} from "./sensitivity";

describe("fail-closed sensitivity marker", () => {
  it("should restrict every state except an explicit cleared", () => {
    expect(isFieldRestricted({})).toBe(true);
    expect(isFieldRestricted({ sensitivity: "unclassified" })).toBe(true);
    expect(isFieldRestricted({ sensitivity: "sensitive" })).toBe(true);
    expect(isFieldRestricted({ sensitivity: "cleared" })).toBe(false);
  });
});

describe("suggestSensitivityFromName", () => {
  it.each([
    ["email", "email addresses"],
    ["name", "personal names"],
    ["phone_number", "phone numbers"],
    ["home_address", "physical addresses"],
    ["ssn", "government identifiers"],
    ["date_of_birth", "dates of birth"],
    ["salary", "financial details"],
    ["password", "credentials or secrets"],
    ["gender", "demographic attributes"],
    ["ip_address", "IP addresses"],
    ["客户姓名", "personal names"],
    ["手机号", "phone numbers"],
    ["身份证号", "government identifiers"],
  ])("should flag %s", (name, reasonFragment) => {
    const reasons = suggestSensitivityFromName(name);
    expect(reasons.length).toBeGreaterThan(0);
    expect(reasons.join(" ")).toContain(reasonFragment);
  });
});

describe("suggestSensitivityFromAnalysis", () => {
  const baseString: StringAnalysis = {
    columnName: "col",
    cardinality: 100,
    uniqueness: 0.9,
    nullCount: 0,
    sampleValues: [],
    dataType: "string",
    semantic: "categorical",
  };

  it("should flag columns whose values look like phone numbers", () => {
    const reasons = suggestSensitivityFromAnalysis({
      ...baseString,
      sampleValues: [
        "+1 (555) 123-4567",
        "555-987-6543",
        "020 7946 0958",
        "+49 30 901820",
        "(212) 555-0142",
      ],
    });
    expect(reasons.join(" ")).toContain("phone numbers");
  });

  it("should not flag date-shaped strings as phone numbers", () => {
    const reasons = suggestSensitivityFromAnalysis({
      ...baseString,
      sampleValues: [
        "2023-01-15",
        "2022-12-31",
        "15.01.2023",
        "1/15/2023",
        "20230115",
      ],
    });
    expect(reasons).toEqual([]);
  });

  it("should tell free text from long codes by the values alone", () => {
    const notes = [
      "Asked for a refund after two weeks",
      "Prefers calls at home",
    ];
    const ids = ["3f1c0d52-8a7e-4b1f-9f55-0c2b6f1f7a10"];
    expect(suggestSensitivityFromValues(notes).join(" ")).toContain(
      "Free-text",
    );
    expect(suggestSensitivityFromValues(ids)).toEqual([]);
  });
});
