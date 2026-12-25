"use strict";
// Used only by the staged, allowlisted deployment. No extra functions are
// exported by the default production entry, and no billing values are needed.
process.env.PCK_SOL_FUNCTIONS_ONLY = "1";
const production = require("./ai-v2-production-entry");
const names = [
  "thoughtIndexFragment", "backfillThoughtIndexes", "betweenThoughtsProfile",
  "findRelatedFragments", "findThreadCandidates", "findThreadMatchesForFragment",
  "bloomingInterviewQuestion", "bloomingInterviewPrepareV2",
  "betweenThoughtsQuestion", "betweenThoughtsCurate", "betweenThoughtsCurateV2",
  "studioThreadPaths", "studioGardenerQuestion", "studioGardenerUsage"
];
for (const name of names) {
  if (typeof production[name]?.run !== "function") throw new Error("Missing callable: " + name);
  exports[name] = production[name];
}
