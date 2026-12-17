// setupFilesAfterEach: close this test file's Prisma connection pool.
import { prisma } from "../../db";

afterAll(async () => {
  await prisma.$disconnect();
});
