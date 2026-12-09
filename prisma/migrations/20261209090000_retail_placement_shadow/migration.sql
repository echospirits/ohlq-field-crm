-- CreateTable
CREATE TABLE "RetailPlacementShadowState" (
    "organizationId" TEXT NOT NULL,
    "initializedThrough" DATE NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RetailPlacementShadowState_pkey" PRIMARY KEY ("organizationId")
);

-- CreateTable
CREATE TABLE "RetailPlacementShadowDay" (
    "organizationId" TEXT NOT NULL,
    "reportDate" DATE NOT NULL,
    "inventoryRevision" TEXT,
    "echoRevision" TEXT,
    "statewideRevision" TEXT,
    "inventoryItemCodes" TEXT[],
    "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RetailPlacementShadowDay_pkey" PRIMARY KEY ("organizationId","reportDate")
);

-- CreateTable
CREATE TABLE "RetailPlacementShadowObservation" (
    "organizationId" TEXT NOT NULL,
    "reportDate" DATE NOT NULL,
    "agencyId" TEXT NOT NULL,
    "itemCode" TEXT NOT NULL,
    "onHand" INTEGER,
    "netRetailBottles" INTEGER,

    CONSTRAINT "RetailPlacementShadowObservation_pkey" PRIMARY KEY ("organizationId","reportDate","agencyId","itemCode")
);

-- CreateTable
CREATE TABLE "RetailPlacementShadowForecast" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "agencyId" TEXT NOT NULL,
    "itemCode" TEXT NOT NULL,
    "issuedOn" DATE NOT NULL,
    "madeAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dataCutoff" DATE NOT NULL,
    "modelVersion" TEXT NOT NULL,
    "expectedBottles" DOUBLE PRECISION,
    "baselineBottles" DOUBLE PRECISION,
    "status" TEXT NOT NULL,
    "evidence" JSONB NOT NULL,

    CONSTRAINT "RetailPlacementShadowForecast_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RetailPlacementShadowEpisode" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "agencyId" TEXT NOT NULL,
    "itemCode" TEXT NOT NULL,
    "detectedOn" DATE NOT NULL,
    "startedOn" DATE NOT NULL,
    "endedOn" DATE,
    "priorHistory" TEXT NOT NULL,
    "forecastId" TEXT,
    "status" TEXT NOT NULL,
    "unscoredReason" TEXT,
    "eligibleDays" INTEGER NOT NULL,
    "actualBottles" INTEGER NOT NULL,
    "gradedOn" DATE,
    "firstCountedOn" DATE,
    "lastCountedOn" DATE,
    "forecastError" DOUBLE PRECISION,
    "baselineError" DOUBLE PRECISION,
    "outcomeVersion" INTEGER NOT NULL,
    "coverage" JSONB NOT NULL,
    "outcomeDigest" TEXT NOT NULL,
    "outcomeHistory" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RetailPlacementShadowEpisode_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RetailPlacementShadowObservation_organizationId_agencyId_it_idx" ON "RetailPlacementShadowObservation"("organizationId", "agencyId", "itemCode", "reportDate");

-- CreateIndex
CREATE UNIQUE INDEX "RetailPlacementShadowForecast_issue_key" ON "RetailPlacementShadowForecast"("organizationId", "agencyId", "itemCode", "issuedOn", "modelVersion");

-- CreateIndex
CREATE UNIQUE INDEX "RetailPlacementShadowForecast_pair_key" ON "RetailPlacementShadowForecast"("organizationId", "agencyId", "itemCode", "id");

-- CreateIndex
CREATE INDEX "RetailPlacementShadowEpisode_review_idx" ON "RetailPlacementShadowEpisode"("organizationId", "startedOn", "id");

-- AddForeignKey
ALTER TABLE "RetailPlacementShadowState" ADD CONSTRAINT "RetailPlacementShadowState_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RetailPlacementShadowDay" ADD CONSTRAINT "RetailPlacementShadowDay_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RetailPlacementShadowObservation" ADD CONSTRAINT "RetailPlacementShadowObservation_organizationId_reportDate_fkey" FOREIGN KEY ("organizationId", "reportDate") REFERENCES "RetailPlacementShadowDay"("organizationId", "reportDate") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RetailPlacementShadowObservation" ADD CONSTRAINT "RetailPlacementShadowObservation_agencyId_fkey" FOREIGN KEY ("agencyId") REFERENCES "Agency"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RetailPlacementShadowForecast" ADD CONSTRAINT "RetailPlacementShadowForecast_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RetailPlacementShadowForecast" ADD CONSTRAINT "RetailPlacementShadowForecast_agencyId_fkey" FOREIGN KEY ("agencyId") REFERENCES "Agency"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RetailPlacementShadowEpisode" ADD CONSTRAINT "RetailPlacementShadowEpisode_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RetailPlacementShadowEpisode" ADD CONSTRAINT "RetailPlacementShadowEpisode_agencyId_fkey" FOREIGN KEY ("agencyId") REFERENCES "Agency"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RetailPlacementShadowEpisode" ADD CONSTRAINT "RetailPlacementShadowEpisode_organizationId_agencyId_itemC_fkey" FOREIGN KEY ("organizationId", "agencyId", "itemCode", "forecastId") REFERENCES "RetailPlacementShadowForecast"("organizationId", "agencyId", "itemCode", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
