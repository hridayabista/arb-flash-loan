import { Request, Response, NextFunction } from "express";
function roleFromToken(req: Request): "admin"|"operator"|"viewer" {
  const h = req.headers["authorization"] || "";
  const tok = Array.isArray(h) ? h[0] : String(h);
  const t = tok.replace(/^Bearer\s+/i, "").trim();
  if (!t) return "viewer";
  if (t === process.env.ADMIN_TOKEN) return "admin";
  if (t === process.env.OPERATOR_TOKEN) return "operator";
  if (t === process.env.VIEWER_TOKEN) return "viewer";
  return "viewer";
}
export function requireRole(min: "viewer"|"operator"|"admin") {
  return (req: Request, res: Response, next: NextFunction) => {
    const r = roleFromToken(req);
    const rank = (x: string) => x==="admin"?3:x==="operator"?2:1;
    if (rank(r) < rank(min)) return res.status(403).json({ ok:false, error:"forbidden" });
    (req as any).role = r; next();
  };
}
