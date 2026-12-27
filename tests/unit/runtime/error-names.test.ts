// The names in a ReferenceError's message: Flash Player 32's traces of ErrorNames.as.
import assert from "node:assert/strict";
import { test } from "node:test";
import { as3Traces, skip } from "../as3-traces.ts";

test("an error names a property by its namespace, its attribute's @ and * for any", {
  skip,
}, async () => {
  const lines = await as3Traces(import.meta.url, "ErrorNames");
  const on = "not found on FilePrivateNS:ErrorNames.Sealed and there is no default value.";
  const sealed = "on FilePrivateNS:ErrorNames.Sealed.";
  assert.deepEqual(lines, [
    `Error #1069: Property with/ns::p ${on}`,
    `Error #1069: Property ErrorNames/private:hidden::p ${on}`,
    `Error #1069: Property withns::name2 ${on}`,
    `Error #1069: Property *::name3 ${on}`,
    `Error #1069: Property p ${on}`,
    `Error #1081: Property p ${on}`,
    `Error #1069: Property with/ns::@p ${on}`,
    `Error #1081: Property * ${on}`,
    `Error #1069: Property with/ns::* ${on}`,
    `Error #1056: Cannot create property with/ns::p ${sealed}`,
    `Error #1056: Cannot create property p ${sealed}`,
    `Error #1037: Cannot assign to a method with/ns::m ${sealed}`,
    `Error #1074: Illegal write to read-only property with/ns::k ${sealed}`,
    `Error #1074: Illegal write to read-only property with/ns::g ${sealed}`,
    `Error #1077: Illegal read of write-only property with/ns::t ${sealed}`,
    "Error #1120: Cannot delete property with/ns::p on String.",
    "Error #1065: Variable with/ns::nothing is not defined.",
    "Error #1065: Variable nothing is not defined.",
    "Error #1070: Method with/ns::p not found on Object",
  ]);
});
