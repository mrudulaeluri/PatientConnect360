-- CreateIndex
CREATE INDEX "Message_conversationId_createdAt_idx" ON "Message"("conversationId", "createdAt");

-- CreateIndex
CREATE INDEX "Message_createdAt_idx" ON "Message"("createdAt");

-- CreateIndex
CREATE INDEX "Visit_patientId_scheduledAt_idx" ON "Visit"("patientId", "scheduledAt");

-- CreateIndex
CREATE INDEX "Visit_clinicianId_scheduledAt_idx" ON "Visit"("clinicianId", "scheduledAt");

-- CreateIndex
CREATE INDEX "VitalSign_patientId_type_recordedAt_idx" ON "VitalSign"("patientId", "type", "recordedAt" DESC);

