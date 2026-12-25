/** The optional parts of a saved measure, checked wherever one arrives. */
import {
  isMeasureContract,
  isMeasureExpression,
  type MeasureContract,
  type MeasureExpression,
} from "@dashframe/types";
import { z } from "zod";

export const filterSchema = z.object({
  id: z.string().optional(),
  field: z.string().min(1),
  operator: z.enum([
    "eq",
    "ne",
    "gt",
    "gte",
    "lt",
    "lte",
    "contains",
    "in",
    "between",
  ]),
  value: z.unknown(),
});
export const measureShape = {
  expression: z.custom<MeasureExpression>(isMeasureExpression).optional(),
  // The same contract a saved metric carries, so a preview aggregates
  // the way the saved chart will.
  contract: z.custom<MeasureContract>(isMeasureContract).optional(),
  filters: z
    .array(
      filterSchema.extend({
        value: z.union([
          z.string(),
          z.number().finite(),
          z.boolean(),
          z.null(),
          z.array(
            z.union([z.string(), z.number().finite(), z.boolean(), z.null()]),
          ),
          z.object({
            low: z.union([z.string(), z.number().finite()]),
            high: z.union([z.string(), z.number().finite()]),
          }),
        ]),
      }),
    )
    .optional(),
  format: z
    .object({
      style: z.enum(["number", "currency", "percent"]),
      decimals: z.number().int().min(0).max(20).optional(),
      currency: z
        .string()
        .regex(/^[A-Z]{3}$/)
        .optional(),
    })
    .optional(),
};
