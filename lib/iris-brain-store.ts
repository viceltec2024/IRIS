import { eq } from "drizzle-orm";
import { getDb } from "../db";
import { appSettings } from "../db/schema";
import { BRAIN_SNAPSHOT_KEY, emptyBrainSnapshot, parseBrainSnapshot, type BrainSnapshot } from "./iris-brain.ts";

export async function loadBrainSnapshot(): Promise<BrainSnapshot> {
  try {
    const [row] = await getDb().select().from(appSettings).where(eq(appSettings.key, BRAIN_SNAPSHOT_KEY)).limit(1);
    return row?.value ? parseBrainSnapshot(row.value) : emptyBrainSnapshot();
  } catch {
    return emptyBrainSnapshot();
  }
}
