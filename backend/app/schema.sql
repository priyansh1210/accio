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

-- One counter per limit and caller, for example "login 203.0.113.7".
CREATE TABLE IF NOT EXISTS rate_limits (
    key       text PRIMARY KEY,
    count     integer NOT NULL,
    resets_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS cart_items (
    user_id  uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    dish_id  text NOT NULL REFERENCES dishes (id),
    quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 50),
    added_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, dish_id)
);

-- A group order lasts until the host orders or ends it. Everyone has cart_items of their own.
CREATE TABLE IF NOT EXISTS groups (
    host_id    uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    code       text NOT NULL UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now()
);

-- The host is in here too. One row per user, so nobody is in two groups.
CREATE TABLE IF NOT EXISTS group_members (
    user_id   uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    host_id   uuid NOT NULL REFERENCES groups (host_id) ON DELETE CASCADE,
    name      text NOT NULL,
    joined_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS group_members_host ON group_members (host_id);

-- One row per user, so a new preview always cancels the one before it.
CREATE TABLE IF NOT EXISTS confirmations (
    user_id     uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    id          text NOT NULL,
    -- Exactly what the user was shown. The order is refused if anything has changed since.
    quote       jsonb NOT NULL,
    asked_twice boolean NOT NULL,
    expires_at  timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS orders (
    id              text PRIMARY KEY,
    user_id         uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    restaurant_id   text NOT NULL REFERENCES restaurants (id),
    -- Unique, so one confirmation can never create two orders.
    confirmation_id text NOT NULL UNIQUE,
    address         text NOT NULL,
    delivery_fee    integer NOT NULL CHECK (delivery_fee >= 0),
    total           integer NOT NULL CHECK (total > 0),
    prep_minutes    integer NOT NULL CHECK (prep_minutes > 0),
    travel_minutes  integer NOT NULL CHECK (travel_minutes >= 0),
    placed_at       timestamptz NOT NULL DEFAULT now(),
    cancelled_at    timestamptz
);
-- Added after the first databases were made, so it cannot be part of CREATE TABLE.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS rating integer CHECK (rating BETWEEN 1 AND 5);
CREATE INDEX IF NOT EXISTS orders_user ON orders (user_id, placed_at DESC);

-- Name and price are copied, so later menu changes do not rewrite old orders.
CREATE TABLE IF NOT EXISTS order_items (
    order_id   text NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
    dish_id    text NOT NULL REFERENCES dishes (id),
    name       text NOT NULL,
    unit_price integer NOT NULL CHECK (unit_price > 0),
    quantity   integer NOT NULL CHECK (quantity > 0),
    PRIMARY KEY (order_id, dish_id)
);
-- Who gets how many, for example "Asha × 1, Ravi × 2". Only in group orders.
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS ordered_by text;
