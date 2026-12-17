import { Request, Response, NextFunction } from "express";
import { getAuthUser } from "../lib/authToken";

// Attaches { id, role } to req.user for any authenticated request.
// Does NOT enforce a specific role — use requireRole for that.
export function requireAuth(req: Request, res: Response, next: NextFunction) {
  const user = getAuthUser(req);
  if (!user) return res.status(401).json({ error: "Unauthorized" });
  (req as any).user = user;
  next();
}
