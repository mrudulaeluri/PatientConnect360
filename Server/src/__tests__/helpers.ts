import bcrypt from "bcrypt";
import request from "supertest";
import { app } from "../app";
import { prisma } from "../db";

export function cookieFrom(res: request.Response): string {
  const raw = res.headers["set-cookie"] as unknown as string[] | undefined;
  return (raw ?? []).map((c) => c.split(";")[0]).join("; ");
}

export async function login(emailOrUsername: string, password: string): Promise<string> {
  const res = await request(app).post("/api/auth/login").send({ emailOrUsername, password });
  if (res.status !== 200) throw new Error(`login ${emailOrUsername} failed with ${res.status}`);
  return cookieFrom(res);
}

let counter = 0;
/** Creates a throwaway user directly in the database. */
export async function createUser(role: "PATIENT" | "CAREGIVER" | "CLINICIAN" | "ADMIN", password: string) {
  counter += 1;
  const username = `t_${role.toLowerCase()}_${Date.now()}_${counter}`;
  return prisma.user.create({
    data: { email: `${username}@tests.pc360.test`, username, role, passwordHash: await bcrypt.hash(password, 4) },
    select: { id: true, username: true, email: true },
  });
}
