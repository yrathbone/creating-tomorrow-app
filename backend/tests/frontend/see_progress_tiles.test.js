// My job search has Job scans, Resumes built and Applications. Skills belongs to My career details, with its panel there.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const FRONTEND = path.join(__dirname, "..", "..", "..", "frontend");
const read = (...p) => fs.readFileSync(path.join(FRONTEND, ...p), "utf8");
const html = read("career", "login.html");
const loginJs = read("career", "login.js");

test("My job search lists Job scans, Resumes built, Application Tracking and Interviews; Skills is in My career details", () => {
  const block = (name) => loginJs.slice(loginJs.indexOf(`const ${name} = [`), loginJs.indexOf("];", loginJs.indexOf(`const ${name} = [`)));
  const activity = block("activityStats");
  const profile = block("profileStats");
  const keys = [...activity.matchAll(/key: "([a-z]+)"/g)].map((m) => m[1]);
  assert.deepStrictEqual(keys, ["history", "resumes", "applications", "interviews"]);
  assert.match(activity, /key: "interviews", panel: "applications", number: interviewCount, label: interviewCount === 1 \? "Interview" : "Interviews"/);
  assert.ok(profile.includes('key: "skills"'), "Skills is a My career details tile");
  assert.match(activity, /"Job Scan" : "Job Scans"/);
  assert.ok(!loginJs.includes("Job & Skill Scan"), "the old scan label is gone");
});

test("the Skills panel sits in My career details, and the scan heading is Job scan history", () => {
  const snapshot = html.indexOf('id="snapshot-panels"');
  const skills = html.indexOf('id="panel-skills"');
  const yourData = html.indexOf('id="your-data-card"');
  assert.ok(snapshot > 0 && snapshot < skills && skills < yourData, "the Skills panel is inside My career details");
  assert.ok(html.includes("Job scan history"), "the scan panel heading says Job scan history");
  assert.ok(!html.includes("Job &amp; Skill Scan History"));
});
