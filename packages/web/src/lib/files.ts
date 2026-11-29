import type {
  FileActionRequest,
  FileActionResults,
  FileCapabilities,
  FileEditSession,
  FileOpenPlan,
} from "@carp2/shared";
import { apiDelete, apiGet, apiPost, apiPut } from "../api";

export function getFileCapabilities(path: string): Promise<FileCapabilities> {
  return apiGet<FileCapabilities>(`/api/files/capabilities?path=${encodeURIComponent(path)}`);
}

export function openFile(path: string): Promise<FileOpenPlan> {
  return apiPost<FileOpenPlan>("/api/files/open", { path });
}

export function fileAction(input: FileActionRequest): Promise<FileActionResults> {
  return apiPost<FileActionResults>("/api/files/actions", input);
}

export interface PreviewTicket {
  token: string;
  url: string;
  expiresAt: number;
}

export interface TextPreview {
  path: string;
  name: string;
  text: string;
  truncated: boolean;
  size: number;
  encoding: string;
  maxBytes: number;
}

export function getPreviewTicket(path: string): Promise<PreviewTicket> {
  return apiGet<PreviewTicket>(`/api/preview/ticket?path=${encodeURIComponent(path)}`);
}

export function getTextPreview(path: string): Promise<TextPreview> {
  return apiGet<TextPreview>(`/api/preview/text?path=${encodeURIComponent(path)}`);
}

export interface EditSessionEnvelope {
  session: FileEditSession;
}

export async function openEditSession(path: string): Promise<FileEditSession> {
  const data = await apiPost<EditSessionEnvelope>("/api/edit/session", { path });
  return data.session;
}

export async function getEditSession(id: string): Promise<FileEditSession> {
  const data = await apiGet<EditSessionEnvelope>(`/api/edit/session/${encodeURIComponent(id)}`);
  return data.session;
}

export function saveEditSession(
  id: string,
  content: string,
  etag: string,
): Promise<{ etag: string; size: number }> {
  return apiPut<{ etag: string; size: number }>(
    `/api/edit/session/${encodeURIComponent(id)}`,
    { content, etag },
  );
}

export function closeEditSession(id: string): Promise<{ closed: boolean }> {
  return apiDelete<{ closed: boolean }>(`/api/edit/session/${encodeURIComponent(id)}`);
}
