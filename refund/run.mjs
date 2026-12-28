import { fixture } from "./fixture.mjs";
import { verify } from "./verify.mjs";
const f = await fixture();
try {
  const report = await verify(f, await f.create(process.argv[2]));
  const cases = report.checks.map(({ tenant, role, operation }) => {
    const id = [tenant, role, operation].join("/");
    return {
      id,
      ok: !report.failures.some((line) => line.startsWith(id + "/")),
    };
  });
  cases.push({ id: "revenue/impact", ok: !report.failures.includes("impact") });
  if (cases.length !== 13 || cases.every((c) => c.ok) !== report.passed)
    throw Error("Incomplete synthetic review");
  console.log(
    JSON.stringify({
      cases,
      impact: report.impact,
      expected: report.expected.alpha[1],
      observed: report.amounts.alpha[1],
    }),
  );
} finally {
  await f.dispose();
}
