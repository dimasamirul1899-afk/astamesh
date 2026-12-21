-- v0.25.0 Marketplace: ulasan & rating pembeli. Satu ulasan per
-- pembelian completed (purchase_id unik; pembeli dapat mengubahnya).
-- status removed = ditarik operator; agregat hanya menghitung active.
CREATE TABLE IF NOT EXISTS skill_reviews (
  id TEXT PRIMARY KEY,
  listing_id TEXT NOT NULL REFERENCES skill_listings(id),
  purchase_id TEXT NOT NULL UNIQUE REFERENCES skill_purchases(id),
  buyer_user_id TEXT NOT NULL REFERENCES users(id),
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  body TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','removed')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_skill_reviews_listing ON skill_reviews(listing_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_skill_reviews_buyer ON skill_reviews(buyer_user_id);
