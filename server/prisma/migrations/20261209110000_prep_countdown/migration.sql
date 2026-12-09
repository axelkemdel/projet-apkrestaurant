-- Durée de préparation annoncée par la cuisine et heure de fin prévue (compte à rebours)
ALTER TABLE "Order" ADD COLUMN "prepMinutes" INTEGER;
ALTER TABLE "Order" ADD COLUMN "estimatedReadyAt" TIMESTAMP(3);
