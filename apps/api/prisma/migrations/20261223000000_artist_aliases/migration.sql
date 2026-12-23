-- ArtistAlias: alternative spellings for identity resolution / search.
CREATE TABLE "ArtistAlias" (
    "id" TEXT NOT NULL,
    "artistId" TEXT NOT NULL,
    "alias" TEXT NOT NULL,
    "normalized" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ArtistAlias_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ArtistAlias_artistId_alias_key" ON "ArtistAlias"("artistId", "alias");
CREATE INDEX "ArtistAlias_normalized_idx" ON "ArtistAlias"("normalized");
ALTER TABLE "ArtistAlias" ADD CONSTRAINT "ArtistAlias_artistId_fkey" FOREIGN KEY ("artistId") REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE;
