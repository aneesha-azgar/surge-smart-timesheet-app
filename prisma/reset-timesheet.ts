/**
 * One-off: makes ONE timesheet look as if it was never submitted.
 * Employee SG-006, week starting Monday 2026-12-21.
 *
 *   npx tsx prisma/reset-timesheet.ts            dry run: changes nothing in the database
 *   npx tsx prisma/reset-timesheet.ts --apply    makes the changes from the last dry run
 *
 * The dry run saves a fingerprint of everything it read. --apply locks the
 * timesheet, reads it all again, and stops if anything is different. It then
 * saves a backup and makes every change in one transaction. The fingerprint
 * and backups are in prisma/reset-backups, which git ignores.
 *
 * One note, written as a reply to the reviewer, is removed from its entry
 * (the backup has it). The hours, all other entries and notes, and the
 * week's task rows are never changed.
 */
import "dotenv/config";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { CalendarNotificationType, Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { weekRangeLabel } from "@/lib/timesheet/week";
import { lockTimesheet } from "@/server/timesheet-approvals/workflow";

const EMPLOYEE_NO = "SG-006";
const EMPLOYEE_NAME = "Sachini Rajapaksha";
const WEEK_START = "2026-12-21";
// The note added while correcting the week during review, and its entry
const REPLY_ENTRY_ID = "cmxwsoi5r00040ktss4qz8qjq";
const REPLY_NOTE_ID = "cmxwy3ijj0005mwtsexgastfm";

const FOLDER = path.join(process.cwd(), "prisma", "reset-backups");
const DRY_RUN_FILE = path.join(FOLDER, "last-dry-run.json");

const TIMESHEET_TYPES: CalendarNotificationType[] = [
  "TIMESHEET_SUBMITTED",
  "TIMESHEET_REVIEW_ASSIGNED",
  "TIMESHEET_CHANGES_REQUESTED",
  "TIMESHEET_RESUBMITTED",
  "TIMESHEET_APPROVED",
  "TIMESHEET_RECALLED",
];

type Tx = Prisma.TransactionClient;

/** Host and database name only, never the user or password */
function databaseName(): string {
  const url = new URL(process.env.DATABASE_URL ?? "");
  return `${url.hostname}${url.pathname}`;
}

/** Reads the timesheet and every row linked to it, in a fixed order */
async function load(tx: Tx) {
  const employee = await tx.employeeProfile.findUnique({
    where: { employeeNo: EMPLOYEE_NO },
    select: { id: true, employeeNo: true, fullName: true },
  });
  if (!employee) throw new Error(`No employee ${EMPLOYEE_NO}.`);
  if (employee.fullName !== EMPLOYEE_NAME) {
    throw new Error(`${EMPLOYEE_NO} is ${employee.fullName}, not ${EMPLOYEE_NAME}.`);
  }
  // "Recalled" notifications can only be matched by name, so it must be unique
  const sameName = await tx.employeeProfile.count({ where: { fullName: employee.fullName } });
  if (sameName !== 1) throw new Error(`${sameName} employees are called ${employee.fullName}.`);

  const timesheet = await tx.timesheet.findUnique({
    where: {
      employeeId_weekStart: {
        employeeId: employee.id,
        weekStart: new Date(`${WEEK_START}T00:00:00Z`),
      },
    },
  });
  if (!timesheet) throw new Error(`${EMPLOYEE_NO} has no timesheet for ${WEEK_START}.`);

  const timesheetId = timesheet.id;
  const entries = await tx.timesheetEntry.findMany({
    where: { timesheetId },
    include: { notes: { orderBy: { id: "asc" } } },
    orderBy: { id: "asc" },
  });
  const tasks = await tx.timesheetTask.findMany({
    where: { timesheetId },
    orderBy: { taskId: "asc" },
  });
  const reviews = await tx.timesheetReview.findMany({
    where: { timesheetId },
    orderBy: { id: "asc" },
  });
  const returns = await tx.timesheetEntryReturn.findMany({
    where: { timesheetId },
    orderBy: { id: "asc" },
  });
  const history = await tx.auditLog.findMany({
    where: {
      entityType: "Timesheet",
      entityId: timesheetId,
      action: { startsWith: "TIMESHEET_" },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const notifications = await tx.calendarNotification.findMany({
    where: {
      type: { in: TIMESHEET_TYPES },
      OR: [
        // Reviewers: the link has this timesheet's id
        { linkPath: `/approvals/${timesheetId}` },
        // The employee: the link only has the week, so the recipient matters
        { recipientId: employee.id, linkPath: `/timesheet?week=${WEEK_START}` },
        // Recalled: the link is just /approvals, so match the exact text
        {
          type: "TIMESHEET_RECALLED",
          title: `Timesheet recalled: ${employee.fullName}`,
          body: { startsWith: `${employee.fullName} recalled ${weekRangeLabel(WEEK_START)}.` },
          createdAt: { gte: timesheet.createdAt },
        },
      ],
    },
    include: { recipient: { select: { employeeNo: true, fullName: true } } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });

  return { employee, timesheet, entries, tasks, reviews, returns, history, notifications };
}

type Snapshot = Awaited<ReturnType<typeof load>>;

const fingerprint = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Includes the database, so a dry run on one can't be applied to another */
const snapshotFingerprint = (snapshot: Snapshot) =>
  fingerprint({ database: databaseName(), snapshot });

/** The entry as it was before the corrections: same hours, no note */
const WITHOUT_REPLY = { description: "", editedByUser: false };

/** The entry with the reply. Stops unless the reply is its only note. */
function replyEntry({ entries }: Snapshot) {
  const entry = entries.find((e) => e.id === REPLY_ENTRY_ID);
  if (!entry || entry.notes.length !== 1 || entry.notes[0].id !== REPLY_NOTE_ID) {
    throw new Error("The reply to the reviewer isn't the only note on its entry any more.");
  }
  return entry;
}

/** The entries as they must be afterwards: the same, without the reply */
function expectedEntries(snapshot: Snapshot) {
  const reply = replyEntry(snapshot);
  return snapshot.entries.map((e) =>
    e.id === reply.id ? { ...e, ...WITHOUT_REPLY, notes: [] } : e,
  );
}

/** Entries and task rows, to compare before and after */
const keptFingerprint = ({ entries, tasks }: Pick<Snapshot, "entries" | "tasks">) =>
  fingerprint({
    // Saving the entry without its note moves its updatedAt
    entries: entries.map((e) => (e.id === REPLY_ENTRY_ID ? { ...e, updatedAt: null } : e)),
    tasks,
  });

function isClean({ timesheet: t, entries, reviews, returns, history, notifications }: Snapshot) {
  return (
    !entries.some((e) => e.notes.some((n) => n.id === REPLY_NOTE_ID)) &&
    t.status === "DRAFT" &&
    t.submittedAt === null &&
    t.submissionVersion === 0 &&
    t.decidedById === null &&
    t.decidedAt === null &&
    t.comment === null &&
    reviews.length + returns.length + history.length + notifications.length === 0
  );
}

function print(snapshot: Snapshot) {
  const { employee, timesheet: t, entries, tasks, reviews, returns, history, notifications } = snapshot;
  const show = (value: Date | string | number | null) =>
    value instanceof Date ? value.toISOString() : JSON.stringify(value);

  console.log(`\nTimesheet ${t.id}: ${employee.fullName} (${employee.employeeNo}), week of ${WEEK_START}`);
  console.log("\nUPDATE Timesheet (1 row)");
  console.log(`  status             ${t.status} -> DRAFT`);
  console.log(`  submittedAt        ${show(t.submittedAt)} -> null`);
  console.log(`  submissionVersion  ${t.submissionVersion} -> 0`);
  console.log(`  decidedById        ${show(t.decidedById)} -> null`);
  console.log(`  decidedAt          ${show(t.decidedAt)} -> null`);
  console.log(`  comment            ${show(t.comment)} -> null`);

  const reply = replyEntry(snapshot);
  console.log("\nUPDATE TimesheetEntry (1 row)");
  console.log(`  ${reply.id}  ${reply.title}`);
  console.log(`  hours         ${reply.hours} (unchanged)`);
  console.log(`  description   ${show(reply.description)} -> ""`);
  console.log(`  editedByUser  ${reply.editedByUser} -> false`);
  console.log("\nDELETE TimesheetEntryNote (1)");
  console.log(`  ${reply.notes[0].id}  ${reply.notes[0].hours} h: ${reply.notes[0].text}`);

  console.log(`\nDELETE TimesheetEntryReturn (${returns.length})`);
  for (const r of returns) console.log(`  ${r.id}  entry ${r.entryId ?? "(removed)"}`);
  console.log(`\nDELETE TimesheetReview (${reviews.length})`);
  for (const r of reviews) console.log(`  ${r.id}  ${r.kind} ${r.status}  ${r.scopeKey}`);
  console.log(`\nDELETE AuditLog (${history.length})`);
  for (const h of history) console.log(`  ${h.id}  ${h.createdAt.toISOString()}  ${h.action}`);
  console.log(`\nDELETE CalendarNotification (${notifications.length})`);
  for (const n of notifications) {
    console.log(`  ${n.id}  ${n.type}  to ${n.recipient.fullName} (${n.recipient.employeeNo})`);
    console.log(`      "${n.title}" | ${n.body} | ${n.linkPath}`);
  }

  const hours = entries.reduce((sum, e) => sum + Number(e.hours ?? 0), 0);
  const notes = entries.reduce((sum, e) => sum + e.notes.length, 0) - 1; // without the reply
  console.log(`\nKEEP ${entries.length} entries (${hours} h), ${notes} notes, ${tasks.length} task rows`);

  const edits = history.filter((h) =>
    ["TIMESHEET_ENTRY_CORRECTED", "TIMESHEET_ENTRY_REMOVED"].includes(h.action),
  );
  if (edits.length) {
    console.log(
      `\nWARNING: ${edits.length} correction(s) were made during review. The hours stay as they are now;` +
        " the record of what was corrected will only be in the backup file.",
    );
  }
}

function prepareFolder() {
  mkdirSync(FOLDER, { recursive: true });
  // Ignores everything in this folder, including this file
  writeFileSync(path.join(FOLDER, ".gitignore"), "*\n");
}

async function dryRun() {
  // One consistent, read-only view of the database
  const snapshot = await prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      return load(tx);
    },
    { isolationLevel: "RepeatableRead", maxWait: 10_000, timeout: 60_000 },
  );
  if (isClean(snapshot)) {
    rmSync(DRY_RUN_FILE, { force: true });
    console.log("\nNothing to do: this timesheet is already a draft that was never submitted.");
    return;
  }
  print(snapshot);
  prepareFolder();
  writeFileSync(
    DRY_RUN_FILE,
    JSON.stringify({ madeAt: new Date(), fingerprint: snapshotFingerprint(snapshot) }, null, 2),
  );
  console.log("\nDry run: nothing in the database was changed.");
}

function expectCount(what: string, actual: number, expected: number) {
  if (actual !== expected) {
    throw new Error(`${what}: expected ${expected} rows, got ${actual}. Everything was rolled back.`);
  }
}

async function apply() {
  if (!existsSync(DRY_RUN_FILE)) throw new Error("Do a dry run first (without --apply).");
  const approved = JSON.parse(readFileSync(DRY_RUN_FILE, "utf8")) as { fingerprint: string };

  const backupFile = await prisma.$transaction(
    async (tx) => {
      // The app's own lock for submit, recall and review, then row locks, so
      // the week and its entries can't be edited either until this ends
      const { timesheet: found } = await load(tx);
      const id = found.id;
      await lockTimesheet(tx, id);
      await tx.$queryRaw`SELECT "id" FROM "Timesheet" WHERE "id" = ${id} FOR UPDATE`;
      await tx.$queryRaw`SELECT "id" FROM "TimesheetEntry" WHERE "timesheetId" = ${id} ORDER BY "id" FOR UPDATE`;

      const before = await load(tx);
      if (snapshotFingerprint(before) !== approved.fingerprint) {
        throw new Error("Something changed since the dry run. Nothing was changed. Do a new dry run and check it.");
      }

      prepareFolder();
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const file = path.join(FOLDER, `backup-${EMPLOYEE_NO}-${WEEK_START}-${stamp}.json`);
      // "wx" refuses to overwrite an earlier backup
      writeFileSync(file, JSON.stringify({ madeAt: new Date(), database: databaseName(), ...before }, null, 2), {
        flag: "wx",
      });

      const ids = (rows: { id: string }[]) => ({ id: { in: rows.map((row) => row.id) } });
      // Returns first: deleting a review would delete its returns too
      const returns = await tx.timesheetEntryReturn.deleteMany({ where: ids(before.returns) });
      expectCount("TimesheetEntryReturn", returns.count, before.returns.length);
      const reviews = await tx.timesheetReview.deleteMany({ where: ids(before.reviews) });
      expectCount("TimesheetReview", reviews.count, before.reviews.length);
      const history = await tx.auditLog.deleteMany({ where: ids(before.history) });
      expectCount("AuditLog", history.count, before.history.length);
      const notifications = await tx.calendarNotification.deleteMany({ where: ids(before.notifications) });
      expectCount("CalendarNotification", notifications.count, before.notifications.length);
      const reply = replyEntry(before);
      const note = await tx.timesheetEntryNote.deleteMany({
        where: { id: REPLY_NOTE_ID, entryId: reply.id },
      });
      expectCount("TimesheetEntryNote", note.count, 1);
      await tx.timesheetEntry.update({ where: { id: reply.id }, data: WITHOUT_REPLY });
      await tx.timesheet.update({
        where: { id },
        data: {
          status: "DRAFT",
          submittedAt: null,
          submissionVersion: 0,
          decidedById: null,
          decidedAt: null,
          comment: null,
        },
      });

      const after = await load(tx);
      if (keptFingerprint(after) !== keptFingerprint({ ...before, entries: expectedEntries(before) })) {
        throw new Error("Entries, notes or task rows aren't as expected. Everything was rolled back.");
      }
      if (!isClean(after)) throw new Error("Something was left over. Everything was rolled back.");
      print(before);
      return file;
    },
    { maxWait: 10_000, timeout: 60_000 },
  );

  rmSync(DRY_RUN_FILE, { force: true });
  console.log("\nDone: the changes above are saved. The hours and all other entries, notes and task rows are unchanged.");
  console.log(`Backup: ${path.relative(process.cwd(), backupFile)}`);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== "--apply")) throw new Error("The only option is --apply.");
  const applying = args.includes("--apply");
  console.log(applying ? "APPLY on" : "DRY RUN on", databaseName());
  await (applying ? apply() : dryRun());
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
