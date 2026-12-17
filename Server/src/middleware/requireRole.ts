// Require Role Middleware
// Ensures that the authenticated user has one of the required roles.

import { Request, Response, NextFunction } from "express";
import { getAuthUser } from "../lib/authToken";

export function requireRole(...roles: string[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    const user = getAuthUser(req);
    if (!user) return res.status(401).json({ error: "Unauthorized" });
    if (roles.length && !roles.includes(user.role)) return res.status(403).json({ error: "Forbidden" });
    (req as any).user = user;
    next();
  };
}

// Convenience middleware for admin-only routes
export const requireAdmin = requireRole("ADMIN");
