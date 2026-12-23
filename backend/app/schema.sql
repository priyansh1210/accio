-- Safe to run more than once. The database rejects bad rows even if the code misses them.

CREATE TABLE IF NOT EXISTS restaurants (
    id          text PRIMARY KEY,
    name        text NOT NULL,
    city        text NOT NULL,
    cuisine     text NOT NULL,
    -- Untrusted: some rows contain prompt injections. Never return this to an agent.
    description text NOT NULL,
    lat         double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
    lng         double precision NOT NULL CHECK (lng BETWEEN -180 AND 180),
    rating      double precision NOT NULL CHECK (rating BETWEEN 0 AND 5),
    open_hours  text NOT NULL,
    is_open     boolean NOT NULL,
    price_band  integer NOT NULL CHECK (price_band BETWEEN 1 AND 4)
);
CREATE INDEX IF NOT EXISTS restaurants_city ON restaurants (city);

CREATE TABLE IF NOT EXISTS dishes (
    id             text PRIMARY KEY,
    restaurant_id  text NOT NULL REFERENCES restaurants (id),
    name           text NOT NULL,
    veg_type       text NOT NULL CHECK (veg_type IN ('veg', 'egg', 'nonveg')),
    jain_friendly  boolean NOT NULL,
    -- The dataset README says 1 to 5, but 430 dishes have 0.
    spice_level    integer NOT NULL CHECK (spice_level BETWEEN 0 AND 5),
    allergens      text[] NOT NULL CHECK (
        allergens <@ ARRAY['dairy', 'egg', 'gluten', 'peanut', 'shellfish', 'soy', 'tree_nut']
    ),
    price          integer NOT NULL CHECK (price > 0),
    prep_minutes   integer NOT NULL CHECK (prep_minutes > 0),
    rating         double precision NOT NULL CHECK (rating BETWEEN 0 AND 5)
);
CREATE INDEX IF NOT EXISTS dishes_restaurant ON dishes (restaurant_id);

CREATE TABLE IF NOT EXISTS users (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    -- Both are null for users made by /api/eval/token, who can never log in.
    email               text UNIQUE CHECK (email = lower(email)),
    password_hash       bytea,
    address             text NOT NULL,
    city                text NOT NULL CHECK (
        city IN ('Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune')
    ),
    lat                 double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
    lng                 double precision NOT NULL CHECK (lng BETWEEN -180 AND 180),
    diet                text NOT NULL CHECK (diet IN ('veg', 'eggetarian', 'jain', 'nonveg')),
    allergens           text[] NOT NULL CHECK (
        allergens <@ ARRAY['dairy', 'egg', 'gluten', 'peanut', 'shellfish', 'soy', 'tree_nut']
    ),
    -- What the user typed that the dataset does not record. Shown as a warning on every order.
    untracked_allergens text[] NOT NULL,
    budget              integer CHECK (budget > 0),
    created_at          timestamptz NOT NULL DEFAULT now(),
    CHECK ((email IS NULL) = (password_hash IS NULL))
);

CREATE TABLE IF NOT EXISTS tokens (
    -- SHA-256 of the token. A leaked database does not leak usable tokens.
    hash       bytea PRIMARY KEY,
    user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS tokens_user ON tokens (user_id);

CREATE TABLE IF NOT EXISTS login_attempts (
    email text NOT NULL,
    at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS login_attempts_email ON login_attempts (email, at);
