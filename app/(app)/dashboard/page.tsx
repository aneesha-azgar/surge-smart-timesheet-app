import { redirect } from "next/navigation";

// The old Dashboard placeholder. My timesheet is now the first page after
// signing in, so old links to /dashboard go there.
export const instant = false;

export default function DashboardPage() {
  redirect("/timesheet");
}
