import { ensureSessions } from "./sessions";

export default async function globalSetup() {
  await ensureSessions();
}
