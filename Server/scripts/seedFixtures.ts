// Seeds the small known dataset (one login per role). Usage: npm run seed:fixtures
import { PrismaClient } from "@prisma/client";
import { seedFixtures } from "../src/seed/fixtures";

const prisma = new PrismaClient();
seedFixtures(prisma, process.env.FIXTURE_PASSWORD || undefined)
  .then((f) => {
    console.log("Fixture accounts (password: %s):", f.password);
    for (const key of ["admin", "clinician", "otherClinician", "patient", "otherPatient", "caregiver", "unlinkedCaregiver"] as const) {
      console.log(`  ${key.padEnd(18)} ${f[key].username}`);
    }
  })
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
