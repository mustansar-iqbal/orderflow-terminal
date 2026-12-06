/** SYNTHETIC results from the real pipeline + offline mock provider (see gen_fixtures.py). Imported by tests only, never by the app. */
import type { AnalysisResult } from "../types";
import a from "./mock_A.json";
import b from "./mock_B.json";
import c from "./mock_C.json";

export const MOCK_LONG = a as unknown as AnalysisResult;
export const MOCK_SHORT = b as unknown as AnalysisResult;
/** WAIT: the trader proposed a direction but a code-side gate withheld it (audit-only copy present). */
export const MOCK_WAIT_GATED = c as unknown as AnalysisResult;
