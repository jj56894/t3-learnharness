import * as fs from "node:fs";
import * as path from "node:path";
import {
  atomicWriteJson,
  atomicWriteYaml,
  ensureDir,
  readJsonSafe,
  readYamlSafe,
} from "./fs-utils.js";
import {
  CourseConfigSchema,
  MaterialsIndexSchema,
  StudyPlanSchema,
  SyllabusSchema,
  TopicSchema,
  VaultConfigSchema,
  type CourseConfig,
  type CourseConfigInput,
  type Deadline,
  type MaterialsIndex,
  type StudyPlan,
  type StudyPlanInput,
  type Syllabus,
  type SyllabusInput,
  type Topic,
  type TopicStatus,
  type VaultConfig,
  type VaultConfigInput,
} from "./schemas.js";

export const COURSE_SLUG_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function isValidCourseSlug(value: string): boolean {
  return COURSE_SLUG_PATTERN.test(value);
}

export function assertValidCourseSlug(value: string): string {
  if (typeof value !== "string" || !isValidCourseSlug(value)) {
    throw new Error(
      `Invalid course slug "${String(value)}": expected /^[a-z0-9][a-z0-9_-]{0,63}$/`,
    );
  }
  return value;
}

export type TopicPatch = Partial<Omit<Topic, "id">> & { id?: string };

export interface UpcomingDeadline extends Deadline {
  courseId: string;
  courseTitle: string;
  courseCode?: string;
  daysUntil: number;
}

export interface VaultStoreOptions {
  now?: () => Date;
}

const DAY_MS = 24 * 60 * 60 * 1000;

type ParsedDeadlineDate = {
  time: number;
  dateOnly: boolean;
};

function parseDeadlineDate(value: string): ParsedDeadlineDate | null {
  const trimmed = value.trim();
  const dateOnlyMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (dateOnlyMatch) {
    const year = Number(dateOnlyMatch[1]);
    const month = Number(dateOnlyMatch[2]);
    const day = Number(dateOnlyMatch[3]);
    const date = new Date(year, month - 1, day, 0, 0, 0, 0);
    if (
      date.getFullYear() !== year ||
      date.getMonth() !== month - 1 ||
      date.getDate() !== day
    ) {
      return null;
    }
    return { time: date.getTime(), dateOnly: true };
  }
  if (trimmed.length === 0) return null;
  const time = Date.parse(trimmed);
  if (Number.isNaN(time)) return null;
  return { time, dateOnly: false };
}

function startOfLocalDay(date: Date): number {
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    0,
    0,
    0,
    0,
  ).getTime();
}

const STATUS_PRIORITY: Record<TopicStatus, number> = {
  needs_practice: 0,
  in_progress: 1,
  not_started: 2,
  mastered: Number.POSITIVE_INFINITY,
};

export class VaultStore {
  readonly vaultDir: string;
  private readonly now: () => Date;

  constructor(vaultDir: string, options: VaultStoreOptions = {}) {
    this.vaultDir = path.resolve(vaultDir);
    this.now = options.now ?? (() => new Date());
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  private get configPath(): string {
    return path.join(this.vaultDir, "config.yaml");
  }

  private get studyPlanPath(): string {
    return path.join(this.vaultDir, "study-plan.yaml");
  }

  private get coursesDir(): string {
    return path.join(this.vaultDir, "courses");
  }

  getCourseDir(courseId: string): string {
    assertValidCourseSlug(courseId);
    return path.join(this.coursesDir, courseId);
  }

  private courseConfigPath(courseId: string): string {
    return path.join(this.getCourseDir(courseId), "course.yaml");
  }

  private syllabusPath(courseId: string): string {
    return path.join(this.getCourseDir(courseId), "syllabus.yaml");
  }

  private materialsIndexPath(courseId: string): string {
    return path.join(this.getCourseDir(courseId), "materials-index.json");
  }

  /* ----------------------------- Vault core ---------------------------- */

  initVault(): VaultConfig {
    ensureDir(this.vaultDir);
    ensureDir(this.coursesDir);
    const timestamp = this.nowIso();

    let config = this.getVaultConfig();
    if (!fs.existsSync(this.configPath)) {
      config = VaultConfigSchema.parse({ updatedAt: timestamp });
      atomicWriteYaml(this.configPath, config);
    }

    if (!fs.existsSync(this.studyPlanPath)) {
      const studyPlan = StudyPlanSchema.parse({ updatedAt: timestamp });
      atomicWriteYaml(this.studyPlanPath, studyPlan);
    }

    return config ?? VaultConfigSchema.parse({});
  }

  getVaultConfig(): VaultConfig | null {
    const raw = readYamlSafe<unknown>(this.configPath);
    if (raw === undefined) return null;
    const parsed = VaultConfigSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  }

  saveVaultConfig(config: VaultConfigInput): VaultConfig {
    const parsed = VaultConfigSchema.parse(config);
    atomicWriteYaml(this.configPath, parsed);
    return parsed;
  }

  getStudyPlan(): StudyPlan | null {
    const raw = readYamlSafe<unknown>(this.studyPlanPath);
    if (raw === undefined) return null;
    const parsed = StudyPlanSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  }

  saveStudyPlan(plan: StudyPlanInput): StudyPlan {
    const parsed = StudyPlanSchema.parse(plan);
    atomicWriteYaml(this.studyPlanPath, parsed);
    return parsed;
  }

  /* ------------------------------ Courses ------------------------------ */

  listCourses(): CourseConfig[] {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(this.coursesDir, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }

    const courses: CourseConfig[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !isValidCourseSlug(entry.name)) continue;
      const course = this.getCourse(entry.name);
      if (course) courses.push(course);
    }
    return courses.sort((a, b) => a.id.localeCompare(b.id));
  }

  getCourse(courseId: string): CourseConfig | null {
    const raw = readYamlSafe<unknown>(this.courseConfigPath(courseId));
    if (raw === undefined) return null;
    const parsed = CourseConfigSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  }

  getSyllabus(courseId: string): Syllabus | null {
    const raw = readYamlSafe<unknown>(this.syllabusPath(courseId));
    if (raw === undefined) return null;
    const parsed = SyllabusSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  }

  upsertCourse(
    course: CourseConfigInput,
    syllabus?: SyllabusInput,
  ): CourseConfig {
    const parsedCourse = CourseConfigSchema.parse(course);
    assertValidCourseSlug(parsedCourse.id);
    const parsedSyllabus = syllabus
      ? SyllabusSchema.parse(syllabus)
      : undefined;
    if (parsedSyllabus && parsedSyllabus.courseId !== parsedCourse.id) {
      throw new Error(
        `Syllabus courseId "${parsedSyllabus.courseId}" does not match course id "${parsedCourse.id}"`,
      );
    }

    ensureDir(this.getCourseDir(parsedCourse.id));
    atomicWriteYaml(this.courseConfigPath(parsedCourse.id), parsedCourse);
    if (parsedSyllabus) {
      atomicWriteYaml(this.syllabusPath(parsedCourse.id), parsedSyllabus);
    }
    return parsedCourse;
  }

  updateTopic(
    courseId: string,
    topicId: string,
    patch: TopicPatch,
  ): Topic {
    const syllabus = this.getSyllabus(courseId);
    if (!syllabus) {
      throw new Error(`Syllabus not found for course: ${courseId}`);
    }
    if (patch.id !== undefined && patch.id !== topicId) {
      throw new Error(
        `Cannot change topic id from "${topicId}" to "${patch.id}"`,
      );
    }

    let updatedTopic: Topic | undefined;
    let found = false;
    const units = syllabus.units.map((unit) => ({
      ...unit,
      topics: unit.topics.map((topic) => {
        if (topic.id !== topicId) return topic;
        found = true;
        const merged = {
          ...topic,
          ...patch,
          id: topic.id,
        };
        updatedTopic = TopicSchema.parse(merged);
        return updatedTopic;
      }),
    }));

    if (!found || !updatedTopic) {
      throw new Error(
        `Topic "${topicId}" not found in syllabus for course "${courseId}"`,
      );
    }

    const updatedSyllabus = SyllabusSchema.parse({
      ...syllabus,
      units,
      updatedAt: this.nowIso(),
    });
    atomicWriteYaml(this.syllabusPath(courseId), updatedSyllabus);
    return updatedTopic;
  }

  /* --------------------------- Materials index ------------------------- */

  getMaterialsIndex(courseId: string): MaterialsIndex | null {
    const raw = readJsonSafe<unknown>(this.materialsIndexPath(courseId));
    if (raw === undefined) return null;
    const parsed = MaterialsIndexSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  }

  saveMaterialsIndex(
    courseId: string,
    index: MaterialsIndex,
  ): MaterialsIndex {
    const parsed = MaterialsIndexSchema.parse(index);
    ensureDir(this.getCourseDir(courseId));
    atomicWriteJson(this.materialsIndexPath(courseId), parsed);
    return parsed;
  }

  /* ------------------------------ Deadlines ---------------------------- */

  getUpcomingDeadlines(withinDays?: number): UpcomingDeadline[] {
    const now = this.now();
    const todayStart = startOfLocalDay(now);
    const nowTime = now.getTime();
    const results: Array<{ deadline: UpcomingDeadline; time: number }> = [];

    for (const course of this.listCourses()) {
      for (const deadline of course.deadlines) {
        const parsed = parseDeadlineDate(deadline.date);
        if (!parsed) continue;

        let daysUntil: number;
        if (parsed.dateOnly) {
          if (parsed.time < todayStart) continue;
          daysUntil = Math.round((parsed.time - todayStart) / DAY_MS);
        } else {
          if (parsed.time < nowTime) continue;
          const deadlineDayStart = startOfLocalDay(new Date(parsed.time));
          daysUntil = Math.round((deadlineDayStart - todayStart) / DAY_MS);
        }

        if (withinDays !== undefined && daysUntil > withinDays) continue;

        const upcoming: UpcomingDeadline = {
          ...deadline,
          courseId: course.id,
          courseTitle: course.title,
          ...(course.code !== undefined ? { courseCode: course.code } : {}),
          daysUntil,
        };
        results.push({ deadline: upcoming, time: parsed.time });
      }
    }

    results.sort(
      (a, b) =>
        a.time - b.time ||
        a.deadline.courseId.localeCompare(b.deadline.courseId) ||
        a.deadline.id.localeCompare(b.deadline.id),
    );
    return results.map((entry) => entry.deadline);
  }

  /* ---------------------------- Recommendations ------------------------ */

  /**
   * Return topics that are ready to study next: not mastered and with every
   * prerequisite mastered. Ordered by urgency (needs_practice, in_progress,
   * not_started), then exam weight, then syllabus order.
   */
  recommendNextTopics(courseId: string): Topic[] {
    const syllabus = this.getSyllabus(courseId);
    if (!syllabus) return [];

    const entries: Array<{
      topic: Topic;
      unitIndex: number;
      topicIndex: number;
    }> = [];
    const topicsById = new Map<string, Topic>();

    syllabus.units.forEach((unit, unitIndex) => {
      unit.topics.forEach((topic, topicIndex) => {
        entries.push({ topic, unitIndex, topicIndex });
        topicsById.set(topic.id, topic);
      });
    });

    const eligible = entries.filter(({ topic }) => {
      if (topic.status === "mastered") return false;
      return topic.prerequisites.every(
        (prerequisiteId) =>
          topicsById.get(prerequisiteId)?.status === "mastered",
      );
    });

    eligible.sort(
      (a, b) =>
        STATUS_PRIORITY[a.topic.status] - STATUS_PRIORITY[b.topic.status] ||
        (b.topic.examWeight ?? 0) - (a.topic.examWeight ?? 0) ||
        a.unitIndex - b.unitIndex ||
        a.topicIndex - b.topicIndex,
    );

    return eligible.map((entry) => entry.topic);
  }
}
