import { getValidFanvueAccessToken } from "./fanvueAuth";

export interface FanvueMediaListInput {
  mediaType?: "image" | "video" | "audio" | "document";
  page?: number;
  size?: number;
  status?: string;
}

export async function listFanvueMedia(input: FanvueMediaListInput = {}): Promise<unknown> {
  const token = await getValidFanvueAccessToken();

  if (!token) {
    return {
      data: [],
      pagination: {
        page: input.page ?? 1,
        size: input.size ?? 15,
        hasMore: false
      },
      mode: "mock_no_fanvue_token"
    };
  }

  const url = new URL("/media", process.env.API_BASE_URL || process.env.FANVUE_API_BASE_URL || "https://api.fanvue.com");
  url.searchParams.set("page", String(input.page ?? 1));
  url.searchParams.set("size", String(input.size ?? 15));
  url.searchParams.set("variants", "thumbnail_gallery");

  if (input.mediaType) {
    url.searchParams.set("mediaType", input.mediaType);
  }

  if (input.status) {
    url.searchParams.set("status", input.status);
  }

  const response = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      "X-Fanvue-API-Version": process.env.FANVUE_API_VERSION || "2025-06-26"
    }
  });

  if (!response.ok) {
    const responseText = await response.text();
    throw new Error(`Fanvue media list failed with ${response.status}: ${responseText.slice(0, 500)}`);
  }

  return response.json();
}
