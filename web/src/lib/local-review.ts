import { http } from "@/lib/api";

declare global {
  interface Window {
    artexLocalReview?: {
      request(path: string, method: string, body?: string): Promise<{ data?: unknown; error?: string }>;
    };
  }
}

export async function reviewHttp<T>(path: string, init?: RequestInit): Promise<T> {
  if (!window.artexLocalReview) return http<T>(path, init);
  const result = await window.artexLocalReview.request(path, init?.method ?? "GET", init?.body as string | undefined);
  if (result.error) throw new Error(result.error);
  return result.data as T;
}
