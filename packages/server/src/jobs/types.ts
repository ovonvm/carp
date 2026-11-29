/** 任务中心共享类型（jobs 表 id 是 TEXT）。 */

export const JOB_TYPES = ["upload", "transcode", "convert", "backup", "patrol", "cleanup"] as const;
export type JobType = (typeof JOB_TYPES)[number];

export const JOB_STATUSES = ["pending", "running", "done", "failed", "canceled"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export interface JobRow {
  id: string;
  type: JobType;
  status: JobStatus;
  progress: number;
  payload: string | null;
  result: string | null;
  error: string | null;
  actor_id: number | null;
  title: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  updated_at: string | null;
}

export interface JobView {
  id: string;
  type: JobType;
  status: JobStatus;
  progress: number;
  title: string;
  actorId: number | null;
  payload: unknown;
  result: unknown;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  updatedAt: string | null;
}

export function jobTypeLabel(type: JobType): string {
  switch (type) {
    case "upload":
      return "上传";
    case "transcode":
      return "转码";
    case "convert":
      return "转换";
    case "backup":
      return "备份";
    case "patrol":
      return "巡检";
    case "cleanup":
      return "清理";
  }
}
