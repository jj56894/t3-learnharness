import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import test from "node:test";
import {
  VaultStore,
  type TopicPatch,
} from "../src/vault-store.js";
import { createTempDir, localDateString } from "./test-helpers.js";

test("VaultStore initializes defaults without overwriting existing files", (t) => {
  const vaultDir = createTempDir(t, "t3lh-vault-init");
  let current = new Date("2025-03-01T09:00:00.000Z");
  const store = new VaultStore(vaultDir, { now: () => current });

  const config = store.initVault();
  assert.equal(fs.existsSync(path.join(vaultDir, "config.yaml")), true);
  assert.equal(fs.existsSync(path.join(vaultDir, "study-plan.yaml")), true);
  assert.equal(fs.existsSync(path.join(vaultDir, "courses")), true);
  assert.equal(config.name, "T3 LearnHarness Vault");
  assert.equal(config.version, 1);
  assert.deepEqual(config.language, {
    explanationLanguage: "auto",
    terminologyLanguage: "en",
  });
  assert.equal(config.updatedAt, "2025-03-01T09:00:00.000Z");

  const plan = store.getStudyPlan();
  assert.ok(plan);
  assert.equal(plan.version, 1);
  assert.deepEqual(plan.items, []);
  assert.equal(plan.updatedAt, "2025-03-01T09:00:00.000Z");

  current = new Date("2025-03-02T09:00:00.000Z");
  store.saveVaultConfig({ name: "My Custom Vault", notes: "keep" });
  const reinit = store.initVault();
  assert.equal(reinit.name, "My Custom Vault");
  assert.equal(reinit.notes, "keep");
  assert.deepEqual(store.listCourses(), []);
});

test("VaultStore upserts courses, validates slugs, and updates topics", (t) => {
  const vaultDir = createTempDir(t, "t3lh-vault-courses");
  let current = new Date("2025-03-01T09:00:00.000Z");
  const advance = (): void => {
    current = new Date(current.getTime() + 60_000);
  };
  const store = new VaultStore(vaultDir, { now: () => current });
  store.initVault();

  assert.throws(
    () =>
      store.upsertCourse({
        id: "../evil",
        title: "Evil",
      }),
    /Invalid course slug/,
  );
  assert.throws(
    () => store.upsertCourse({ id: "UPPER", title: "Upper" }),
    /Invalid course slug/,
  );
  assert.throws(
    () =>
      store.upsertCourse({
        id: "a".repeat(65),
        title: "Too long",
      }),
    /Invalid course slug/,
  );
  assert.throws(() => store.getCourse("../evil"), /Invalid course slug/);

  const course = store.upsertCourse(
    {
      id: "cs101",
      code: "CS101",
      title: "Introduction to Computer Science",
      term: "Fall 2025",
      language: { explanationLanguage: "bs" },
      materialRoots: ["materials"],
      deadlines: [],
    },
    {
      version: 1,
      courseId: "cs101",
      updatedAt: "2025-03-01T09:00:00.000Z",
      units: [
        {
          id: "foundations",
          title: "Foundations",
          topics: [
            {
              id: "t1",
              title: "Recursion basics",
              status: "in_progress",
              examWeight: 2,
            },
            {
              id: "t2",
              title: "Recursion trees",
              prerequisites: ["t1"],
              examWeight: 5,
            },
            {
              id: "t3",
              title: "Memoization",
              prerequisites: ["t2"],
              examWeight: 4,
            },
          ],
        },
        {
          id: "graphs",
          title: "Graphs",
          topics: [
            {
              id: "t4",
              title: "Graph traversal",
              status: "needs_practice",
              examWeight: 1,
            },
            {
              id: "t5",
              title: "Dijkstra",
              prerequisites: ["t4"],
              examWeight: 3,
            },
            {
              id: "t6",
              title: "Advanced topics",
              prerequisites: ["does-not-exist"],
            },
          ],
        },
      ],
    },
  );
  assert.equal(course.id, "cs101");
  assert.equal(course.code, "CS101");
  assert.equal(course.language.explanationLanguage, "bs");
  assert.equal(course.language.terminologyLanguage, "en");
  assert.deepEqual(course.materialRoots, ["materials"]);

  const courseDir = path.join(vaultDir, "courses", "cs101");
  assert.equal(fs.existsSync(path.join(courseDir, "course.yaml")), true);
  assert.equal(fs.existsSync(path.join(courseDir, "syllabus.yaml")), true);
  assert.equal(store.getCourse("cs101")?.title, "Introduction to Computer Science");
  assert.equal(store.getCourse("missing-course"), null);
  assert.equal(store.getSyllabus("cs101")?.units.length, 2);
  assert.equal(store.getSyllabus("missing-course"), null);

  store.upsertCourse({ id: "cs202", code: "CS202", title: "Data Structures" });
  assert.deepEqual(
    store.listCourses().map((item) => item.id),
    ["cs101", "cs202"],
  );

  // Malformed/extra slugs in courses/ are ignored.
  fs.mkdirSync(path.join(vaultDir, "courses", "BAD SLUG"), { recursive: true });
  fs.mkdirSync(path.join(vaultDir, "courses", "empty-course"), {
    recursive: true,
  });
  assert.deepEqual(
    store.listCourses().map((item) => item.id),
    ["cs101", "cs202"],
  );

  // Syllabus courseId must match the course.
  assert.throws(
    () =>
      store.upsertCourse(
        { id: "cs303", title: "Mismatch" },
        {
          courseId: "cs999",
          updatedAt: "2025-03-01T09:00:00.000Z",
          units: [],
        },
      ),
    /does not match course id/,
  );

  advance();
  const updated = store.updateTopic("cs101", "t2", {
    status: "mastered",
    linkedChatIds: ["chat-2"],
    notes: "solid understanding",
    prerequisites: ["t1"],
  });
  assert.equal(updated.id, "t2");
  assert.equal(updated.status, "mastered");
  assert.deepEqual(updated.linkedChatIds, ["chat-2"]);
  assert.equal(updated.notes, "solid understanding");
  const updatedSyllabus = store.getSyllabus("cs101");
  assert.equal(updatedSyllabus?.updatedAt, current.toISOString());
  assert.equal(
    updatedSyllabus?.units[0].topics.find((topic) => topic.id === "t2")?.status,
    "mastered",
  );
  assert.throws(
    () => store.updateTopic("cs101", "unknown-topic", { status: "mastered" }),
    /not found/,
  );
  assert.throws(
    () => store.updateTopic("cs999", "t1", { status: "mastered" }),
    /Syllabus not found/,
  );
  assert.throws(
    () => store.updateTopic("cs101", "t1", { id: "other-id" }),
    /Cannot change topic id/,
  );
  assert.throws(() =>
    store.updateTopic("cs101", "t1", {
      unknownField: true,
    } as unknown as TopicPatch),
  );
});

test("VaultStore recommends topics only after prerequisites are mastered", (t) => {
  const vaultDir = createTempDir(t, "t3lh-vault-recommend");
  const store = new VaultStore(vaultDir);
  store.initVault();
  store.upsertCourse(
    { id: "cs101", title: "CS" },
    {
      courseId: "cs101",
      updatedAt: "2025-03-01T09:00:00.000Z",
      units: [
        {
          id: "unit-1",
          title: "Unit 1",
          topics: [
            { id: "t1", title: "Basics", status: "in_progress", examWeight: 1 },
            {
              id: "t2",
              title: "Builds on basics",
              prerequisites: ["t1"],
              examWeight: 5,
            },
            {
              id: "t3",
              title: "Builds on t2",
              prerequisites: ["t2"],
              examWeight: 4,
            },
            {
              id: "t4",
              title: "Independent",
              status: "needs_practice",
              examWeight: 1,
            },
            {
              id: "t5",
              title: "After t4",
              prerequisites: ["t4"],
              examWeight: 3,
            },
            {
              id: "t6",
              title: "Unknown prerequisite",
              prerequisites: ["missing"],
            },
            {
              id: "t7",
              title: "Already mastered",
              status: "mastered",
            },
          ],
        },
      ],
    },
  );

  assert.deepEqual(
    store.recommendNextTopics("cs101").map((topic) => topic.id),
    ["t4", "t1"],
  );

  store.updateTopic("cs101", "t4", { status: "mastered" });
  assert.deepEqual(
    store.recommendNextTopics("cs101").map((topic) => topic.id),
    ["t1", "t5"],
  );

  store.updateTopic("cs101", "t1", { status: "mastered" });
  assert.deepEqual(
    store.recommendNextTopics("cs101").map((topic) => topic.id),
    ["t2", "t5"],
  );
  assert.equal(
    store.recommendNextTopics("cs101").some((topic) => topic.id === "t3"),
    false,
  );

  store.updateTopic("cs101", "t2", { status: "mastered" });
  assert.deepEqual(
    store.recommendNextTopics("cs101").map((topic) => topic.id),
    ["t3", "t5"],
  );

  store.updateTopic("cs101", "t5", { status: "needs_practice" });
  assert.deepEqual(
    store.recommendNextTopics("cs101").map((topic) => topic.id),
    ["t5", "t3"],
  );

  assert.deepEqual(store.recommendNextTopics("missing-course"), []);
});

test("VaultStore aggregates upcoming deadlines across courses", (t) => {
  const vaultDir = createTempDir(t, "t3lh-vault-deadlines");
  const now = new Date(2025, 2, 1, 9, 0, 0, 0);
  const store = new VaultStore(vaultDir, { now: () => now });
  store.initVault();

  store.upsertCourse({
    id: "cs101",
    code: "CS101",
    title: "Intro to CS",
    deadlines: [
      {
        id: "past",
        title: "Past quiz",
        date: localDateString(now, -1),
        kind: "quiz",
      },
      {
        id: "today",
        title: "Midterm",
        date: localDateString(now, 0),
        kind: "midterm",
      },
      {
        id: "final",
        title: "Final exam",
        date: localDateString(now, 4),
        kind: "final",
      },
      {
        id: "project",
        title: "Project",
        date: localDateString(now, 45),
        kind: "project",
      },
      {
        id: "invalid",
        title: "No date",
        date: "not-a-date",
      },
    ],
  });
  store.upsertCourse({
    id: "cs202",
    code: "CS202",
    title: "Data Structures",
    deadlines: [
      {
        id: "homework",
        title: "Homework 1",
        date: localDateString(now, 2),
        kind: "homework",
      },
    ],
  });

  const upfront = store.getUpcomingDeadlines();
  assert.deepEqual(
    upfront.map((deadline) => `${deadline.courseId}:${deadline.id}`),
    ["cs101:today", "cs202:homework", "cs101:final", "cs101:project"],
  );
  assert.deepEqual(
    upfront.map((deadline) => deadline.daysUntil),
    [0, 2, 4, 45],
  );
  assert.equal(upfront[0].courseTitle, "Intro to CS");
  assert.equal(upfront[0].courseCode, "CS101");
  assert.equal(upfront[0].kind, "midterm");

  assert.deepEqual(
    store.getUpcomingDeadlines(2).map((deadline) => deadline.id),
    ["today", "homework"],
  );
  assert.deepEqual(
    store.getUpcomingDeadlines(0).map((deadline) => deadline.id),
    ["today"],
  );
});

test("VaultStore round-trips materials-index.json safely", (t) => {
  const vaultDir = createTempDir(t, "t3lh-vault-materials");
  const store = new VaultStore(vaultDir);
  store.initVault();
  assert.equal(store.getMaterialsIndex("cs101"), null);

  const index = {
    version: 1 as const,
    generatedAt: "2025-03-01T09:00:00.000Z",
    roots: ["/materials"],
    entries: [],
    warnings: [],
  };
  store.saveMaterialsIndex("cs101", index);
  assert.deepEqual(store.getMaterialsIndex("cs101"), index);
  assert.throws(() => store.saveMaterialsIndex("../escape", index));
  assert.throws(() => store.getMaterialsIndex("../escape"));

  fs.writeFileSync(
    path.join(vaultDir, "courses", "cs101", "materials-index.json"),
    "{ broken json",
  );
  assert.equal(store.getMaterialsIndex("cs101"), null);
});
