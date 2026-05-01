import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { createContentItem, listActiveContentItems } from "../services/contentCatalog";

const createContentItemSchema = z.object({
  title: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).default(""),
  teaserText: z.string().trim().min(1).max(500),
  mediaUuids: z.array(z.string().trim().min(1)).min(1).max(4),
  priceCents: z.number().int().min(300),
  tags: z.array(z.string().trim().min(1).max(40)).max(10).default([]),
  status: z.enum(["active", "paused"]).default("active")
});

export const contentAdminRouter = Router();

contentAdminRouter.get("/admin/content", async (req: Request, res: Response, next) => {
  try {
    if (!isAuthorizedAdminRequest(req)) {
      res.status(401).json({ ok: false, error: "unauthorized" });
      return;
    }

    const items = await listActiveContentItems();
    res.json({ ok: true, items });
  } catch (error) {
    next(error);
  }
});

contentAdminRouter.post("/admin/content", async (req: Request, res: Response, next) => {
  try {
    if (!isAuthorizedAdminRequest(req)) {
      res.status(401).json({ ok: false, error: "unauthorized" });
      return;
    }

    const parsed = createContentItemSchema.safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({
        ok: false,
        error: "invalid_content_item",
        details: parsed.error.flatten()
      });
      return;
    }

    const item = await createContentItem(parsed.data);
    res.status(201).json({ ok: true, item });
  } catch (error) {
    next(error);
  }
});

function isAuthorizedAdminRequest(req: Request): boolean {
  const adminToken = process.env.OAUTH_ADMIN_TOKEN || process.env.ADMIN_API_TOKEN;

  if (!adminToken) {
    return process.env.NODE_ENV !== "production";
  }

  return req.header("x-oauth-admin-token") === adminToken || req.header("x-admin-api-token") === adminToken;
}
