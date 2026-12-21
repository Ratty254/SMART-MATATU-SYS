require("dotenv").config();

const fs = require("fs");
const express = require("express");
const cors = require("cors");
const path = require("path");
const crypto = require("crypto");
const Database = require("better-sqlite3");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");

const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET;

if (!JWT_SECRET) {
    throw new Error("JWT_SECRET environment variable is required");
}

const hasLiveDarajaConfig = Boolean(
    process.env.MPESA_CONSUMER_KEY &&
    process.env.MPESA_CONSUMER_SECRET &&
    process.env.MPESA_SHORTCODE &&
    process.env.MPESA_PASSKEY &&
    process.env.MPESA_CALLBACK_URL
);

const frontendDir = path.join(__dirname, "..", "frontend");
const pagesDir = path.join(frontendDir, "pages");

app.use(cors());
app.use(express.json({ limit: "4mb" }));
app.use(express.static(frontendDir));
app.use(express.static(pagesDir));

app.get("/", (req, res) => {
    const indexPage = path.join(pagesDir, "index.html");
    const loginPage = path.join(pagesDir, "login.html");

    if (fs.existsSync(indexPage)) {
        return res.sendFile(indexPage);
    }
    if (fs.existsSync(loginPage)) {
        return res.sendFile(loginPage);
    }
    return res.status(404).send("No entry page found in frontend/pages.");
});

const databasePath = path.join(__dirname, "smart-matatu.db");
const db = new Database(databasePath);

db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

console.log("SERVER DATABASE PATH:", databasePath);


// GENERAL DATABASE HELPERS


function getTableColumns(tableName) {
    return db.prepare(`PRAGMA table_info(${tableName})`).all();
}

function addColumnIfMissing(tableName, columnName, columnDefinition) {
    const exists = getTableColumns(tableName)
        .some(column => column.name === columnName);

    if (!exists) {
        db.exec(`
            ALTER TABLE ${tableName}
            ADD COLUMN ${columnName} ${columnDefinition}
        `);

        console.log(`Migration: ${tableName}.${columnName} added.`);
    }
}

function isValidEmail(email) {
    return (
        typeof email === "string" &&
        /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
    );
}

function publicUser(user) {
    if (!user) return null;

    return {
        id: user.id,
        username: user.username,
        email: user.email || "",
        role: user.role,
        status: user.status || "active",
        sacco_id: user.sacco_id ?? null,
        avatar_url: user.avatar_url || null,
        created_at: user.created_at
    };
}

function validPositiveId(value) {
    const num = Number(value);
    return Number.isInteger(num) && num > 0;
}

function roundMoney(value) {
    return Number(Number(value).toFixed(2));
}

function normalizePhoneNumber(phone) {
    if (typeof phone !== "string") return null;
    const digits = phone.replace(/\D/g, "");
    if (/^254[17]\d{8}$/.test(digits)) return digits;
    if (/^0[17]\d{8}$/.test(digits)) return "254" + digits.slice(1);
    if (/^[17]\d{8}$/.test(digits)) return "254" + digits;
    return null;
}

function normalizePlateNumber(plate) {
    if (typeof plate !== "string") return null;
    const clean = plate.trim().toUpperCase().replace(/\s+/g, " ");
    if (!/^[A-Z0-9 -]{4,15}$/.test(clean)) return null;
    return clean;
}

function isValidDateString(value) {
    return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.trim());
}

function escapeCsvField(value) {
    if (value === null || value === undefined) return "";
    const str = String(value);
    if (/[",\n\r]/.test(str)) {
        return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
}


// TRANSACTIONS TABLE


db.exec(`
    CREATE TABLE IF NOT EXISTS transactions (
        id TEXT PRIMARY KEY,
        fare REAL NOT NULL CHECK (fare > 0),
        passengers INTEGER NOT NULL CHECK (passengers >= 1),
        total REAL NOT NULL,
        paymentmethod TEXT NOT NULL,
        route TEXT,
        status TEXT NOT NULL,
        dateTime TEXT NOT NULL
    )
`);

addColumnIfMissing("transactions", "route", "TEXT");
addColumnIfMissing("transactions", "route_id", "INTEGER");
addColumnIfMissing("transactions", "boarding_stage_id", "INTEGER");
addColumnIfMissing("transactions", "alighting_stage_id", "INTEGER");
addColumnIfMissing("transactions", "created_by_user_id", "INTEGER");
addColumnIfMissing("transactions", "trip_id", "INTEGER");
addColumnIfMissing("transactions", "vehicle_id", "INTEGER");
addColumnIfMissing("transactions", "expected_total", "REAL");
addColumnIfMissing("transactions", "amount_received", "REAL");
addColumnIfMissing("transactions", "mpesa_receipt_number", "TEXT");
addColumnIfMissing("transactions", "phone_number", "TEXT");

db.exec(`
    UPDATE transactions
    SET expected_total = total
    WHERE expected_total IS NULL;

    UPDATE transactions
    SET amount_received = total
    WHERE amount_received IS NULL;
`);

console.log(
    "SERVER DATABASE COUNT:",
    db.prepare("SELECT COUNT(*) AS count FROM transactions").get().count
);


// USERS TABLE


db.exec(`
    CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL
            CHECK (role IN ('conductor', 'sacco_manager', 'admin')),
        email TEXT,
        avatar_url TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
`);

addColumnIfMissing("users", "email", "TEXT");
addColumnIfMissing("users", "avatar_url", "TEXT");
addColumnIfMissing("users", "status", "TEXT NOT NULL DEFAULT 'active'");
addColumnIfMissing("users", "sacco_id", "INTEGER");

const findUserByUsername = db.prepare(`
    SELECT id, username, password_hash, email, avatar_url, role, status, sacco_id, created_at
    FROM users
    WHERE username = ?
`);

const findUserById = db.prepare(`
    SELECT id, username, password_hash, email, avatar_url, role, status, sacco_id, created_at
    FROM users
    WHERE id = ?
`);

const findUserByEmail = db.prepare(`
    SELECT id
    FROM users
    WHERE LOWER(email) = LOWER(?)
`);

const insertUser = db.prepare(`
    INSERT INTO users (username, password_hash, role, email, status)
    VALUES (?, ?, ?, ?, ?)
`);

const getAllUsers = db.prepare(`
    SELECT id, username, email, avatar_url, role, status, sacco_id, created_at
    FROM users
    ORDER BY created_at DESC, id DESC
`);

const updateUserStatus = db.prepare(`
    UPDATE users
    SET status = ?
    WHERE id = ?
`);

const countActiveAdmins = db.prepare(`
    SELECT COUNT(*) AS count
    FROM users
    WHERE role = 'admin'
    AND status = 'active'
`);


// SACCO TABLE


db.exec(`
    CREATE TABLE IF NOT EXISTS saccos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sacco_code TEXT NOT NULL UNIQUE,
        sacco_name TEXT NOT NULL,
        county TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
`);


// ROUTES TABLE


db.exec(`
    CREATE TABLE IF NOT EXISTS routes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        route_code TEXT NOT NULL UNIQUE,
        sacco_id INTEGER NOT NULL,
        route_name TEXT NOT NULL,
        origin TEXT NOT NULL,
        destination TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        verification_status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (sacco_id) REFERENCES saccos(id)
    )
`);


// FLEET MANAGEMENT TABLE (CONNECTED TO SACCOS & ROUTES)


db.exec(`
    CREATE TABLE IF NOT EXISTS vehicles (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        plate_number TEXT NOT NULL UNIQUE,
        fleet_code TEXT UNIQUE,
        sacco_id INTEGER NOT NULL,
        assigned_route_id INTEGER,
        assigned_conductor_id INTEGER,
        model TEXT,
        seat_capacity INTEGER NOT NULL DEFAULT 14,
        status TEXT NOT NULL DEFAULT 'active'
            CHECK (status IN ('active', 'maintenance', 'inactive')),
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (sacco_id) REFERENCES saccos(id),
        FOREIGN KEY (assigned_route_id) REFERENCES routes(id) ON DELETE SET NULL,
        FOREIGN KEY (assigned_conductor_id) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_vehicles_route
        ON vehicles(assigned_route_id);

    CREATE INDEX IF NOT EXISTS idx_vehicles_sacco_status
        ON vehicles(sacco_id, status);
`);


// ROUTE STAGES TABLE


db.exec(`
    CREATE TABLE IF NOT EXISTS route_stages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        route_id INTEGER NOT NULL,
        stage_order INTEGER NOT NULL,
        stop_name TEXT NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (route_id)
            REFERENCES routes(id)
            ON DELETE CASCADE,
        UNIQUE (route_id, stage_order)
    )
`);


// STAGE-BASED FARE TABLES


db.exec(`
    CREATE TABLE IF NOT EXISTS route_fares (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        route_id INTEGER NOT NULL,
        boarding_stage_id INTEGER NOT NULL,
        alighting_stage_id INTEGER NOT NULL,
        fare REAL NOT NULL CHECK (fare > 0),
        created_by_user_id INTEGER,
        updated_by_user_id INTEGER,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,

        FOREIGN KEY (route_id)
            REFERENCES routes(id)
            ON DELETE CASCADE,

        FOREIGN KEY (boarding_stage_id)
            REFERENCES route_stages(id)
            ON DELETE CASCADE,

        FOREIGN KEY (alighting_stage_id)
            REFERENCES route_stages(id)
            ON DELETE CASCADE,

        FOREIGN KEY (created_by_user_id)
            REFERENCES users(id)
            ON DELETE SET NULL,

        FOREIGN KEY (updated_by_user_id)
            REFERENCES users(id)
            ON DELETE SET NULL,

        UNIQUE (
            route_id,
            boarding_stage_id,
            alighting_stage_id
        ),

        CHECK (boarding_stage_id <> alighting_stage_id)
    );

    CREATE INDEX IF NOT EXISTS idx_route_fares_route
        ON route_fares(route_id);

    CREATE INDEX IF NOT EXISTS idx_route_fares_stages
        ON route_fares(boarding_stage_id, alighting_stage_id);
`);

db.exec(`
    CREATE TABLE IF NOT EXISTS fare_change_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        route_id INTEGER NOT NULL,
        boarding_stage_id INTEGER NOT NULL,
        alighting_stage_id INTEGER NOT NULL,
        previous_fare REAL,
        new_fare REAL NOT NULL,
        action TEXT NOT NULL,
        changed_by_user_id INTEGER,
        changed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,

        FOREIGN KEY (route_id)
            REFERENCES routes(id)
            ON DELETE CASCADE,

        FOREIGN KEY (boarding_stage_id)
            REFERENCES route_stages(id)
            ON DELETE CASCADE,

        FOREIGN KEY (alighting_stage_id)
            REFERENCES route_stages(id)
            ON DELETE CASCADE,

        FOREIGN KEY (changed_by_user_id)
            REFERENCES users(id)
            ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_fare_logs_route
        ON fare_change_logs(route_id);

    CREATE INDEX IF NOT EXISTS idx_fare_logs_changed_at
        ON fare_change_logs(changed_at DESC);
`);

console.log("Stage-based fare tables initialized.");


// TRIPS TABLE AND MIGRATION


db.exec(`
    CREATE TABLE IF NOT EXISTS trips (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        trip_code TEXT NOT NULL UNIQUE,
        route_id INTEGER NOT NULL,
        vehicle_id INTEGER,
        created_by_user_id INTEGER NOT NULL,
        assigned_conductor_user_id INTEGER,
        required_fare REAL,
        fare_condition TEXT NOT NULL DEFAULT 'Standard',
        fare_notes TEXT,
        status TEXT NOT NULL DEFAULT 'active'
            CHECK (status IN ('active', 'completed')),
        started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        completed_at TEXT,
        FOREIGN KEY (route_id) REFERENCES routes(id),
        FOREIGN KEY (vehicle_id) REFERENCES vehicles(id) ON DELETE SET NULL,
        FOREIGN KEY (created_by_user_id) REFERENCES users(id)
    )
`);

addColumnIfMissing("trips", "vehicle_id", "INTEGER REFERENCES vehicles(id)");
addColumnIfMissing("trips", "assigned_conductor_user_id", "INTEGER");
addColumnIfMissing("trips", "fare_condition", "TEXT NOT NULL DEFAULT 'Standard'");
addColumnIfMissing("trips", "fare_notes", "TEXT");

const tripTableDefinition = db.prepare(`
    SELECT sql
    FROM sqlite_master
    WHERE type = 'table' AND name = 'trips'
`).get();

if (
    tripTableDefinition &&
    /required_fare\s+REAL\s+NOT\s+NULL/i.test(tripTableDefinition.sql)
) {
    console.log("Migrating trips table to support variable/condition-based fares.");

    db.pragma("foreign_keys = OFF");

    try {
        const migrateTrips = db.transaction(() => {
            db.exec(`
                CREATE TABLE trips_new (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    trip_code TEXT NOT NULL UNIQUE,
                    route_id INTEGER NOT NULL,
                    vehicle_id INTEGER,
                    created_by_user_id INTEGER NOT NULL,
                    assigned_conductor_user_id INTEGER,
                    required_fare REAL,
                    fare_condition TEXT NOT NULL DEFAULT 'Standard',
                    fare_notes TEXT,
                    status TEXT NOT NULL DEFAULT 'active'
                        CHECK (status IN ('active', 'completed')),
                    started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    completed_at TEXT,
                    FOREIGN KEY (route_id) REFERENCES routes(id),
                    FOREIGN KEY (vehicle_id) REFERENCES vehicles(id) ON DELETE SET NULL,
                    FOREIGN KEY (created_by_user_id) REFERENCES users(id)
                );

                INSERT INTO trips_new (
                    id,
                    trip_code,
                    route_id,
                    created_by_user_id,
                    assigned_conductor_user_id,
                    required_fare,
                    status,
                    started_at,
                    completed_at
                )
                SELECT
                    id,
                    trip_code,
                    route_id,
                    created_by_user_id,
                    assigned_conductor_user_id,
                    required_fare,
                    status,
                    started_at,
                    completed_at
                FROM trips;

                DROP TABLE trips;

                ALTER TABLE trips_new RENAME TO trips;
            `);
        });

        migrateTrips();
        console.log("Trips migration completed.");
    } finally {
        db.pragma("foreign_keys = ON");
    }
}

db.exec(`
    CREATE INDEX IF NOT EXISTS idx_trips_route_status
        ON trips(route_id, status);

    CREATE INDEX IF NOT EXISTS idx_trips_vehicle
        ON trips(vehicle_id);

    CREATE INDEX IF NOT EXISTS idx_trips_creator
        ON trips(created_by_user_id);

    CREATE INDEX IF NOT EXISTS idx_trips_conductor
        ON trips(assigned_conductor_user_id);

    CREATE INDEX IF NOT EXISTS idx_transactions_trip
        ON transactions(trip_id);

    CREATE INDEX IF NOT EXISTS idx_transactions_vehicle
        ON transactions(vehicle_id);
`);

console.log("Trip management database initialized.");


// EXPENSES TABLE


db.exec(`
    CREATE TABLE IF NOT EXISTS expenses (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        expense_code TEXT NOT NULL UNIQUE,
        vehicle_id INTEGER,
        route_id INTEGER,
        trip_id INTEGER,
        category TEXT NOT NULL
            CHECK (category IN ('Fuel', 'Maintenance', 'Crew Allowance', 'SACCO Fee', 'Insurance & Licensing', 'Other')),
        amount REAL NOT NULL CHECK (amount > 0),
        payment_method TEXT NOT NULL DEFAULT 'Cash',
        receipt_ref TEXT,
        description TEXT,
        expense_date TEXT NOT NULL,
        recorded_by_user_id INTEGER NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (vehicle_id) REFERENCES vehicles(id) ON DELETE SET NULL,
        FOREIGN KEY (route_id) REFERENCES routes(id) ON DELETE SET NULL,
        FOREIGN KEY (trip_id) REFERENCES trips(id) ON DELETE SET NULL,
        FOREIGN KEY (recorded_by_user_id) REFERENCES users(id)
    );

    CREATE INDEX IF NOT EXISTS idx_expenses_date
        ON expenses(expense_date);

    CREATE INDEX IF NOT EXISTS idx_expenses_vehicle
        ON expenses(vehicle_id);

    CREATE INDEX IF NOT EXISTS idx_expenses_route
        ON expenses(route_id);
`);


// FINANCIAL RECONCILIATIONS TABLE


db.exec(`
    CREATE TABLE IF NOT EXISTS reconciliations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        reconciliation_code TEXT NOT NULL UNIQUE,
        reconciliation_date TEXT NOT NULL,
        vehicle_id INTEGER,
        route_id INTEGER,
        trip_id INTEGER,
        conductor_user_id INTEGER,
        expected_fare_total REAL NOT NULL,
        recorded_mpesa_total REAL NOT NULL,
        verified_mpesa_total REAL NOT NULL,
        recorded_cash_total REAL NOT NULL,
        actual_cash_remitted REAL NOT NULL,
        variance_amount REAL NOT NULL,
        status TEXT NOT NULL DEFAULT 'balanced'
            CHECK (status IN ('balanced', 'shortage', 'overage', 'resolved')),
        notes TEXT,
        reconciled_by_user_id INTEGER NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (vehicle_id) REFERENCES vehicles(id) ON DELETE SET NULL,
        FOREIGN KEY (route_id) REFERENCES routes(id) ON DELETE SET NULL,
        FOREIGN KEY (trip_id) REFERENCES trips(id) ON DELETE SET NULL,
        FOREIGN KEY (conductor_user_id) REFERENCES users(id) ON DELETE SET NULL,
        FOREIGN KEY (reconciled_by_user_id) REFERENCES users(id)
    );

    CREATE INDEX IF NOT EXISTS idx_reconciliations_date
        ON reconciliations(reconciliation_date DESC);

    CREATE INDEX IF NOT EXISTS idx_reconciliations_vehicle
        ON reconciliations(vehicle_id);
`);


// MPESA PAYMENTS TABLE


db.exec(`
    CREATE TABLE IF NOT EXISTS mpesa_payments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        merchant_request_id TEXT,
        checkout_request_id TEXT NOT NULL UNIQUE,
        phone_number TEXT NOT NULL,
        amount REAL NOT NULL CHECK (amount > 0),
        account_reference TEXT,
        transaction_desc TEXT,
        trip_id INTEGER,
        route_id INTEGER,
        vehicle_id INTEGER,
        boarding_stage_id INTEGER,
        alighting_stage_id INTEGER,
        passengers INTEGER NOT NULL DEFAULT 1,
        required_fare_per_passenger REAL,
        status TEXT NOT NULL DEFAULT 'pending'
            CHECK (status IN ('pending', 'completed', 'failed', 'cancelled')),
        mpesa_receipt_number TEXT,
        result_code TEXT,
        result_desc TEXT,
        created_by_user_id INTEGER,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (trip_id) REFERENCES trips(id) ON DELETE SET NULL,
        FOREIGN KEY (route_id) REFERENCES routes(id) ON DELETE SET NULL,
        FOREIGN KEY (vehicle_id) REFERENCES vehicles(id) ON DELETE SET NULL,
        FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_mpesa_checkout_id
        ON mpesa_payments(checkout_request_id);
`);

addColumnIfMissing("mpesa_payments", "vehicle_id", "INTEGER REFERENCES vehicles(id)");


// NOTIFICATIONS TABLE


db.exec(`
    CREATE TABLE IF NOT EXISTS notifications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event_key TEXT NOT NULL,
        user_id INTEGER NOT NULL,
        recipient_role TEXT NOT NULL,
        transaction_id TEXT,
        actor_user_id INTEGER,
        sacco_id INTEGER,
        route_id INTEGER,
        notification_type TEXT NOT NULL,
        severity TEXT NOT NULL DEFAULT 'medium'
            CHECK (severity IN ('low', 'medium', 'high', 'critical')),
        title TEXT NOT NULL,
        message TEXT NOT NULL,
        expected_amount REAL,
        recorded_amount REAL,
        verified_amount REAL,
        difference_amount REAL,
        verification_source TEXT,
        status TEXT NOT NULL DEFAULT 'unread'
            CHECK (status IN ('unread', 'read', 'acknowledged', 'investigating', 'resolved')),
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        read_at TEXT,
        acknowledged_at TEXT,
        resolved_at TEXT,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (transaction_id) REFERENCES transactions(id) ON DELETE SET NULL,
        FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE SET NULL,
        FOREIGN KEY (sacco_id) REFERENCES saccos(id) ON DELETE SET NULL,
        FOREIGN KEY (route_id) REFERENCES routes(id) ON DELETE SET NULL,
        UNIQUE (event_key, user_id)
    );

    CREATE INDEX IF NOT EXISTS idx_notifications_user_status
        ON notifications(user_id, status);

    CREATE INDEX IF NOT EXISTS idx_notifications_user_created
        ON notifications(user_id, created_at DESC);

    CREATE INDEX IF NOT EXISTS idx_notifications_transaction
        ON notifications(transaction_id);

    CREATE INDEX IF NOT EXISTS idx_notifications_severity_status
        ON notifications(severity, status);
`);

console.log("SACCO, fleet, routes, expenses, and reconciliation tables initialized.");


// INITIAL SACCO, ROUTE, FLEET & STAGES (NYERI TO CHAKA)


const insertSacco = db.prepare(`
    INSERT OR IGNORE INTO saccos
    (sacco_code, sacco_name, county)
    VALUES (?, ?, ?)
`);

insertSacco.run("NYK-001", "Nyekicha SACCO", "Nyeri");

const nyekicha = db.prepare(`
    SELECT id FROM saccos WHERE sacco_code = ?
`).get("NYK-001");

const insertRoute = db.prepare(`
    INSERT OR IGNORE INTO routes (
        route_code,
        sacco_id,
        route_name,
        origin,
        destination,
        status,
        verification_status
    )
    VALUES (?, ?, ?, ?, ?, ?, ?)
`);

insertRoute.run(
    "NYR-001",
    nyekicha.id,
    "Nyeri Town - Chaka",
    "Nyeri Town",
    "Chaka",
    "active",
    "approved"
);

const nyeriChakaRoute = db.prepare(`
    SELECT id FROM routes WHERE route_code = ?
`).get("NYR-001");

const insertStage = db.prepare(`
    INSERT OR IGNORE INTO route_stages (route_id, stage_order, stop_name)
    VALUES (?, ?, ?)
`);

const nyeriChakaStages = [
    [1, "Nyeri Town"],
    [2, "Kamakwa"],
    [3, "Kiganjo"],
    [4, "Chaka"]
];

const seedStages = db.transaction(() => {
    for (const [stageOrder, stopName] of nyeriChakaStages) {
        insertStage.run(nyeriChakaRoute.id, stageOrder, stopName);
    }
});

seedStages();

db.prepare(`
    INSERT OR IGNORE INTO vehicles (
        plate_number,
        fleet_code,
        sacco_id,
        assigned_route_id,
        model,
        seat_capacity,
        status
    )
    VALUES (?, ?, ?, ?, ?, ?, ?)
`).run(
    "KDA 101A",
    "NYK-01",
    nyekicha.id,
    nyeriChakaRoute.id,
    "Toyota Hiace",
    14,
    "active"
);

console.log("Nyekicha SACCO pilot, default vehicle, and Nyeri-Chaka stages initialized.");

console.log(
    "REGISTERED SACCOS:",
    db.prepare("SELECT COUNT(*) AS count FROM saccos").get().count
);

console.log(
    "REGISTERED ROUTES:",
    db.prepare("SELECT COUNT(*) AS count FROM routes").get().count
);

console.log(
    "REGISTERED VEHICLES:",
    db.prepare("SELECT COUNT(*) AS count FROM vehicles").get().count
);

console.log(
    "REGISTERED STAGES:",
    db.prepare("SELECT COUNT(*) AS count FROM route_stages").get().count
);


// AUTHENTICATION AND AUTHORIZATION

function authenticateToken(req, res, next) {
    const authHeader = req.headers["authorization"];
    const token = authHeader && authHeader.split(" ")[1];

    if (!token) {
        return res.status(401).json({
            status: "error",
            message: "Authentication required. Please log in."
        });
    }

    jwt.verify(token, JWT_SECRET, (error, decodedUser) => {
        if (error) {
            return res.status(403).json({
                status: "error",
                message: "Invalid or expired authentication token."
            });
        }

        const currentUser = findUserById.get(decodedUser.id);

        if (!currentUser) {
            return res.status(401).json({
                status: "error",
                message: "User account no longer exists."
            });
        }

        if (currentUser.status !== "active") {
            return res.status(403).json({
                status: "error",
                message: "Your account is not active. Contact an administrator."
            });
        }

        req.user = {
            id: currentUser.id,
            username: currentUser.username,
            email: currentUser.email,
            role: currentUser.role,
            status: currentUser.status,
            sacco_id: currentUser.sacco_id ?? null
        };

        next();
    });
}

function authorizeRoles(...allowedRoles) {
    return (req, res, next) => {
        if (!req.user || !allowedRoles.includes(req.user.role)) {
            return res.status(403).json({
                status: "error",
                message: "Access denied. You do not have permission."
            });
        }

        next();
    };
}


// DISCREPANCY NOTIFICATION FUNCTION


function createDiscrepancyNotifications({
    eventKey,
    transactionId = null,
    actorUserId,
    routeId = null,
    notificationType,
    severity,
    title,
    message,
    expectedAmount = null,
    recordedAmount = null,
    verifiedAmount = null,
    differenceAmount = null,
    verificationSource = null
}) {
    const route = validPositiveId(routeId)
        ? db.prepare(`
            SELECT id, sacco_id, route_name
            FROM routes
            WHERE id = ?
        `).get(Number(routeId))
        : null;

    const recipients = db.prepare(`
        SELECT id, role
        FROM users
        WHERE status = 'active'
          AND (
            role = 'admin'
            OR id = ?
            OR (role = 'sacco_manager' AND sacco_id = ?)
          )
    `).all(actorUserId || -1, route ? route.sacco_id : -1);

    const insertNotification = db.prepare(`
        INSERT OR IGNORE INTO notifications (
            event_key, user_id, recipient_role, transaction_id,
            actor_user_id, sacco_id, route_id, notification_type,
            severity, title, message, expected_amount,
            recorded_amount, verified_amount, difference_amount,
            verification_source
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertMany = db.transaction(() => {
        for (const recipient of recipients) {
            insertNotification.run(
                eventKey,
                recipient.id,
                recipient.role,
                transactionId,
                actorUserId || null,
                route ? route.sacco_id : null,
                route ? route.id : null,
                notificationType,
                severity,
                title,
                message,
                expectedAmount,
                recordedAmount,
                verifiedAmount,
                differenceAmount,
                verificationSource
            );
        }
    });

    insertMany();
    return recipients.length;
}


// HEALTH CHECK


app.get("/api/health", (req, res) => {
    return res.json({
        status: "success",
        message: "Smart Matatu backend is running.",
        database: "SQLite",
        timestamp: new Date().toISOString()
    });
});


// LOGIN


app.post("/api/auth/login", (req, res) => {
    const { username, password } = req.body || {};

    if (
        typeof username !== "string" ||
        typeof password !== "string" ||
        !username.trim() ||
        !password
    ) {
        return res.status(400).json({
            status: "error",
            message: "Username and password are required."
        });
    }

    const user = findUserByUsername.get(username.trim());

    if (!user || !bcrypt.compareSync(password, user.password_hash)) {
        return res.status(401).json({
            status: "error",
            message: "Invalid username or password."
        });
    }

    if (user.status !== "active") {
        return res.status(403).json({
            status: "error",
            message:
                user.status === "pending"
                    ? "Your account is awaiting administrator approval."
                    : "Your account has been suspended."
        });
    }

    const token = jwt.sign(
        {
            id: user.id,
            username: user.username,
            role: user.role
        },
        JWT_SECRET,
        { expiresIn: "12h" }
    );

    return res.json({
        status: "success",
        message: "Login successful.",
        token,
        user: publicUser(user)
    });
});


// REGISTRATION


app.post("/api/auth/register", async (req, res) => {
    const { username, email, password, role } = req.body || {};

    if (
        typeof username !== "string" ||
        !/^[a-zA-Z0-9\_.-]{3,30}$/.test(username.trim())
    ) {
        return res.status(400).json({
            status: "error",
            message: "Username must contain 3 to 30 valid characters."
        });
    }

    if (!isValidEmail(email)) {
        return res.status(400).json({
            status: "error",
            message: "Please provide a valid email address."
        });
    }

    if (typeof password !== "string" || password.length < 8) {
        return res.status(400).json({
            status: "error",
            message: "Password must contain at least 8 characters."
        });
    }

    if (!["conductor", "sacco_manager"].includes(role)) {
        return res.status(400).json({
            status: "error",
            message: "Invalid registration role."
        });
    }

    const cleanUsername = username.trim();
    const cleanEmail = email.trim().toLowerCase();

    if (findUserByUsername.get(cleanUsername)) {
        return res.status(409).json({
            status: "error",
            message: "Username already exists."
        });
    }

    if (findUserByEmail.get(cleanEmail)) {
        return res.status(409).json({
            status: "error",
            message: "Email address is already registered."
        });
    }

    try {
        const passwordHash = await bcrypt.hash(password, 12);

        const result = insertUser.run(
            cleanUsername,
            passwordHash,
            role,
            cleanEmail,
            "pending"
        );

        return res.status(201).json({
            status: "success",
            message: "Registration successful. Your account is awaiting administrator approval.",
            user: publicUser(
                findUserById.get(Number(result.lastInsertRowid))
            )
        });
    } catch (error) {
        console.error("Registration failed:", error);

        return res.status(500).json({
            status: "error",
            message: "Could not complete registration."
        });
    }
});


// ADMIN USER MANAGEMENT


app.post(
    "/api/users",
    authenticateToken,
    authorizeRoles("admin"),
    async (req, res) => {
        const { username, password, role, email } = req.body || {};

        if (
            typeof username !== "string" ||
            typeof password !== "string" ||
            !/^[a-zA-Z0-9\_.-]{3,30}$/.test(username.trim()) ||
            password.length < 8 ||
            !["conductor", "sacco_manager"].includes(role)
        ) {
            return res.status(400).json({
                status: "error",
                message: "Invalid username, password, or role. Password must have at least 8 characters."
            });
        }

        const cleanEmail =
            typeof email === "string" && email.trim()
                ? email.trim().toLowerCase()
                : null;

        if (cleanEmail && !isValidEmail(cleanEmail)) {
            return res.status(400).json({
                status: "error",
                message: "Invalid email address."
            });
        }

        if (cleanEmail && findUserByEmail.get(cleanEmail)) {
            return res.status(409).json({
                status: "error",
                message: "Email address is already registered."
            });
        }

        try {
            const passwordHash = await bcrypt.hash(password, 12);

            const result = insertUser.run(
                username.trim(),
                passwordHash,
                role,
                cleanEmail,
                "active"
            );

            return res.status(201).json({
                status: "success",
                message: "User account created successfully.",
                user: publicUser(
                    findUserById.get(Number(result.lastInsertRowid))
                )
            });
        } catch (error) {
            console.error("User creation failed:", error);

            return res.status(500).json({
                status: "error",
                message: "Could not create user."
            });
        }
    }
);

app.get(
    "/api/users",
    authenticateToken,
    authorizeRoles("admin", "sacco_manager"),
    (req, res) => {
        try {
            const users = getAllUsers.all().map(publicUser);

            return res.json({
                status: "success",
                count: users.length,
                users
            });
        } catch (error) {
            console.error("User retrieval failed:", error);

            return res.status(500).json({
                status: "error",
                message: "Could not retrieve user accounts."
            });
        }
    }
);

app.patch(
    "/api/users/:id/status",
    authenticateToken,
    authorizeRoles("admin"),
    (req, res) => {
        const userId = Number(req.params.id);
        const { status } = req.body || {};

        if (!validPositiveId(userId)) {
            return res.status(400).json({
                status: "error",
                message: "Invalid user ID."
            });
        }

        if (!["active", "pending", "suspended"].includes(status)) {
            return res.status(400).json({
                status: "error",
                message: "Status must be active, pending, or suspended."
            });
        }

        const targetUser = findUserById.get(userId);

        if (!targetUser) {
            return res.status(404).json({
                status: "error",
                message: "User account not found."
            });
        }

        if (userId === req.user.id && status !== "active") {
            return res.status(400).json({
                status: "error",
                message: "You cannot suspend or deactivate your own account."
            });
        }

        if (
            targetUser.role === "admin" &&
            targetUser.status === "active" &&
            status !== "active" &&
            countActiveAdmins.get().count <= 1
        ) {
            return res.status(400).json({
                status: "error",
                message: "The last active administrator cannot be suspended or deactivated."
            });
        }

        try {
            updateUserStatus.run(status, userId);

            return res.json({
                status: "success",
                message: `User account ${status} successfully.`,
                user: publicUser(findUserById.get(userId))
            });
        } catch (error) {
            console.error("User status update failed:", error);

            return res.status(500).json({
                status: "error",
                message: "Could not update user status."
            });
        }
    }
);

app.patch(
    "/api/users/:id/assignment",
    authenticateToken,
    authorizeRoles("admin"),
    (req, res) => {
        const userId = Number(req.params.id);
        const { sacco_id } = req.body || {};

        if (!validPositiveId(userId)) {
            return res.status(400).json({
                status: "error",
                message: "Invalid user ID."
            });
        }

        if (sacco_id !== null && !validPositiveId(sacco_id)) {
            return res.status(400).json({
                status: "error",
                message: "sacco_id must be a valid SACCO ID or null."
            });
        }

        const targetUser = findUserById.get(userId);

        if (!targetUser) {
            return res.status(404).json({
                status: "error",
                message: "User account not found."
            });
        }

        if (targetUser.role === "admin") {
            return res.status(400).json({
                status: "error",
                message: "SACCO assignment is only available for conductors and SACCO managers."
            });
        }

        if (sacco_id !== null) {
            const sacco = db.prepare(
                "SELECT id FROM saccos WHERE id = ?"
            ).get(Number(sacco_id));

            if (!sacco) {
                return res.status(404).json({
                    status: "error",
                    message: "Selected SACCO does not exist."
                });
            }
        }

        db.prepare(`
            UPDATE users
            SET sacco_id = ?
            WHERE id = ?
        `).run(sacco_id !== null ? Number(sacco_id) : null, userId);

        return res.json({
            status: "success",
            message: "User SACCO assignment updated.",
            user: publicUser(findUserById.get(userId))
        });
    }
);

app.delete(
    "/api/users/:id",
    authenticateToken,
    authorizeRoles("admin"),
    (req, res) => {
        const userId = Number(req.params.id);

        if (!validPositiveId(userId)) {
            return res.status(400).json({
                status: "error",
                message: "Invalid user ID."
            });
        }

        if (userId === req.user.id) {
            return res.status(400).json({
                status: "error",
                message: "You cannot delete your own account."
            });
        }

        const targetUser = findUserById.get(userId);

        if (!targetUser) {
            return res.status(404).json({
                status: "error",
                message: "User account not found."
            });
        }

        if (targetUser.role === "admin") {
            return res.status(403).json({
                status: "error",
                message: "Administrator accounts cannot be deleted through this endpoint."
            });
        }

        try {
            db.prepare("DELETE FROM users WHERE id = ?").run(userId);

            return res.json({
                status: "success",
                message: "User account deleted successfully.",
                deletedUserId: userId
            });
        } catch (error) {
            console.error("User deletion failed:", error);

            return res.status(500).json({
                status: "error",
                message: "Could not delete user account."
            });
        }
    }
);


// USER PROFILE & PASSWORD


app.get("/api/users/me", authenticateToken, (req, res) => {
    try {
        const user = findUserById.get(req.user.id);

        if (!user) {
            return res.status(404).json({
                status: "error",
                message: "User profile not found."
            });
        }

        return res.json({
            status: "success",
            user: publicUser(user)
        });
    } catch (error) {
        console.error("Profile retrieval failed:", error);

        return res.status(500).json({
            status: "error",
            message: "Could not retrieve your profile."
        });
    }
});

app.patch("/api/users/me", authenticateToken, (req, res) => {
    const { username, email } = req.body || {};

    if (
        typeof username !== "string" ||
        !/^[a-zA-Z0-9\_.-]{3,30}$/.test(username.trim())
    ) {
        return res.status(400).json({
            status: "error",
            message: "Username must contain 3 to 30 valid characters."
        });
    }

    if (!isValidEmail(email)) {
        return res.status(400).json({
            status: "error",
            message: "Please provide a valid email address."
        });
    }

    const cleanUsername = username.trim();
    const cleanEmail = email.trim().toLowerCase();

    const existingUsername = findUserByUsername.get(cleanUsername);
    if (existingUsername && existingUsername.id !== req.user.id) {
        return res.status(409).json({
            status: "error",
            message: "That username is already in use."
        });
    }

    const existingEmail = findUserByEmail.get(cleanEmail);
    if (existingEmail && existingEmail.id !== req.user.id) {
        return res.status(409).json({
            status: "error",
            message: "That email address is already in use."
        });
    }

    try {
        db.prepare(`
            UPDATE users
            SET username = ?, email = ?
            WHERE id = ?
        `).run(cleanUsername, cleanEmail, req.user.id);

        return res.json({
            status: "success",
            message: "Profile updated successfully.",
            user: publicUser(findUserById.get(req.user.id))
        });
    } catch (error) {
        console.error("Profile update failed:", error);

        return res.status(500).json({
            status: "error",
            message: "Could not update your profile."
        });
    }
});

app.patch("/api/users/me/avatar", authenticateToken, (req, res) => {
    const rawAvatar = req.body?.avatar_url;

    if (typeof rawAvatar !== "string" || !rawAvatar.trim()) {
        return res.status(400).json({
            status: "error",
            message: "A valid avatar_url is required."
        });
    }

    const avatarUrl = rawAvatar.trim();
    const isAllowedAvatar =
        /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/i.test(avatarUrl) ||
        /^https?:\/\/[^\s]+$/i.test(avatarUrl) ||
        /^(\/|\.\.\/)[^\s]+$/.test(avatarUrl);

    if (!isAllowedAvatar) {
        return res.status(400).json({
            status: "error",
            message: "Unsupported avatar format. Use PNG, JPG, WEBP, or an HTTP(S) URL."
        });
    }

    if (avatarUrl.length > 3_000_000) {
        return res.status(413).json({
            status: "error",
            message: "Avatar payload is too large."
        });
    }

    try {
        db.prepare(`
            UPDATE users
            SET avatar_url = ?
            WHERE id = ?
        `).run(avatarUrl, req.user.id);

        const updatedUser = findUserById.get(req.user.id);

        return res.json({
            status: "success",
            message: "Profile picture updated successfully.",
            avatar_url: updatedUser.avatar_url,
            user: publicUser(updatedUser)
        });
    } catch (error) {
        console.error("Avatar update failed:", error);
        return res.status(500).json({
            status: "error",
            message: "Could not update your profile picture."
        });
    }
});

app.post("/api/users/me/change-password", authenticateToken, async (req, res) => {
    const { currentPassword, newPassword } = req.body || {};

    if (
        typeof currentPassword !== "string" ||
        typeof newPassword !== "string" ||
        !currentPassword ||
        !newPassword
    ) {
        return res.status(400).json({
            status: "error",
            message: "Current and new passwords are required."
        });
    }

    if (newPassword.length < 8) {
        return res.status(400).json({
            status: "error",
            message: "New password must contain at least 8 characters."
        });
    }

    if (currentPassword === newPassword) {
        return res.status(400).json({
            status: "error",
            message: "New password must be different from your current password."
        });
    }

    try {
        const user = findUserById.get(req.user.id);
        if (!user) {
            return res.status(404).json({
                status: "error",
                message: "User account not found."
            });
        }

        const matches = await bcrypt.compare(currentPassword, user.password_hash);
        if (!matches) {
            return res.status(401).json({
                status: "error",
                message: "Current password is incorrect."
            });
        }

        const passwordHash = await bcrypt.hash(newPassword, 12);

        db.prepare(`
            UPDATE users
            SET password_hash = ?
            WHERE id = ?
        `).run(passwordHash, req.user.id);

        return res.json({
            status: "success",
            message: "Password changed successfully."
        });
    } catch (error) {
        console.error("Password change failed:", error);

        return res.status(500).json({
            status: "error",
            message: "Could not change your password."
        });
    }
});


// ROUTE VERIFICATION


const getRouteById = db.prepare(`
    SELECT id, route_code, route_name, sacco_id,
           status, verification_status
    FROM routes
    WHERE id = ?
`);

const getVehicleById = db.prepare(`
    SELECT id, plate_number, fleet_code, sacco_id, assigned_route_id,
           assigned_conductor_id, model, seat_capacity, status, created_at
    FROM vehicles
    WHERE id = ?
`);

const getRouteStageByRouteAndId = db.prepare(`
    SELECT id, route_id, stage_order, stop_name
    FROM route_stages
    WHERE id = ? AND route_id = ?
`);

app.patch(
    "/api/routes/:id/verification",
    authenticateToken,
    authorizeRoles("admin"),
    (req, res) => {
        const routeId = Number(req.params.id);
        const { verification_status } = req.body || {};

        if (!validPositiveId(routeId)) {
            return res.status(400).json({
                status: "error",
                message: "Invalid route ID."
            });
        }

        if (!["approved", "rejected", "pending"].includes(verification_status)) {
            return res.status(400).json({
                status: "error",
                message: "Verification status must be approved, rejected, or pending."
            });
        }

        const route = getRouteById.get(routeId);

        if (!route) {
            return res.status(404).json({
                status: "error",
                message: "Route not found."
            });
        }

        db.prepare(`
            UPDATE routes
            SET verification_status = ?
            WHERE id = ?
        `).run(verification_status, routeId);

        return res.json({
            status: "success",
            message: `Route ${verification_status} successfully.`,
            route: db.prepare(`
                SELECT id, route_code, route_name, status, verification_status
                FROM routes
                WHERE id = ?
            `).get(routeId)
        });
    }
);


// FLEET MANAGEMENT (CONNECTED WITH ROUTE MANAGEMENT)


app.get(
    "/api/vehicles",
    authenticateToken,
    authorizeRoles("admin", "sacco_manager", "conductor"),
    (req, res) => {
        try {
            let sql = `
                SELECT
                    v.*,
                    s.sacco_name,
                    s.sacco_code,
                    r.route_name AS assigned_route_name,
                    r.route_code AS assigned_route_code,
                    r.verification_status AS assigned_route_verification,
                    u.username AS assigned_conductor_username
                FROM vehicles v
                INNER JOIN saccos s ON s.id = v.sacco_id
                LEFT JOIN routes r ON r.id = v.assigned_route_id
                LEFT JOIN users u ON u.id = v.assigned_conductor_id
                WHERE 1 = 1
            `;
            const params = [];

            if (validPositiveId(req.query.route_id)) {
                sql += " AND v.assigned_route_id = ?";
                params.push(Number(req.query.route_id));
            }

            if (req.query.status && ["active", "maintenance", "inactive"].includes(req.query.status)) {
                sql += " AND v.status = ?";
                params.push(req.query.status);
            }

            sql += " ORDER BY v.plate_number ASC, v.id DESC";

            const vehicles = db.prepare(sql).all(...params);
            return res.json({
                status: "success",
                count: vehicles.length,
                vehicles
            });
        } catch (error) {
            console.error("Vehicle retrieval failed:", error);
            return res.status(500).json({
                status: "error",
                message: "Could not retrieve fleet vehicles."
            });
        }
    }
);

app.post(
    "/api/vehicles",
    authenticateToken,
    authorizeRoles("admin", "sacco_manager"),
    (req, res) => {
        const {
            plate_number,
            fleet_code,
            sacco_id,
            assigned_route_id,
            assigned_conductor_id,
            model,
            seat_capacity,
            status
        } = req.body || {};

        const cleanPlate = normalizePlateNumber(plate_number);
        if (!cleanPlate) {
            return res.status(400).json({
                status: "error",
                message: "Enter a valid vehicle registration number (e.g., KDA 123B)."
            });
        }

        let targetSaccoId = Number(sacco_id);
        if (!validPositiveId(targetSaccoId) && req.user.sacco_id) {
            targetSaccoId = Number(req.user.sacco_id);
        }
        if (!validPositiveId(targetSaccoId) && nyekicha) {
            targetSaccoId = Number(nyekicha.id);
        }

        const sacco = db.prepare("SELECT id FROM saccos WHERE id = ?").get(targetSaccoId);
        if (!sacco) {
            return res.status(404).json({
                status: "error",
                message: "Selected SACCO does not exist."
            });
        }

        let cleanRouteId = null;
        if (assigned_route_id !== undefined && assigned_route_id !== null && assigned_route_id !== "") {
            if (!validPositiveId(assigned_route_id)) {
                return res.status(400).json({
                    status: "error",
                    message: "Invalid assigned route ID."
                });
            }
            const route = getRouteById.get(Number(assigned_route_id));
            if (!route) {
                return res.status(404).json({
                    status: "error",
                    message: "Assigned route does not exist."
                });
            }
            cleanRouteId = route.id;
        }

        let cleanConductorId = null;
        if (assigned_conductor_id !== undefined && assigned_conductor_id !== null && assigned_conductor_id !== "") {
            if (!validPositiveId(assigned_conductor_id)) {
                return res.status(400).json({
                    status: "error",
                    message: "Invalid conductor ID."
                });
            }
            const conductor = findUserById.get(Number(assigned_conductor_id));
            if (!conductor) {
                return res.status(404).json({
                    status: "error",
                    message: "Assigned user does not exist."
                });
            }
            cleanConductorId = conductor.id;
        }

        const capacity = Number.parseInt(seat_capacity, 10);
        const cleanCapacity = Number.isInteger(capacity) && capacity >= 4 && capacity <= 100
            ? capacity
            : 14;

        const cleanStatus = ["active", "maintenance", "inactive"].includes(status)
            ? status
            : "active";

        const cleanFleetCode =
            typeof fleet_code === "string" && fleet_code.trim()
                ? fleet_code.trim().toUpperCase().slice(0, 24)
                : null;

        const cleanModel =
            typeof model === "string" && model.trim()
                ? model.trim().slice(0, 80)
                : null;

        try {
            const result = db.prepare(`
                INSERT INTO vehicles (
                    plate_number,
                    fleet_code,
                    sacco_id,
                    assigned_route_id,
                    assigned_conductor_id,
                    model,
                    seat_capacity,
                    status
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
                cleanPlate,
                cleanFleetCode,
                targetSaccoId,
                cleanRouteId,
                cleanConductorId,
                cleanModel,
                cleanCapacity,
                cleanStatus
            );

            const created = db.prepare(`
                SELECT
                    v.*,
                    s.sacco_name,
                    r.route_name AS assigned_route_name,
                    u.username AS assigned_conductor_username
                FROM vehicles v
                INNER JOIN saccos s ON s.id = v.sacco_id
                LEFT JOIN routes r ON r.id = v.assigned_route_id
                LEFT JOIN users u ON u.id = v.assigned_conductor_id
                WHERE v.id = ?
            `).get(Number(result.lastInsertRowid));

            return res.status(201).json({
                status: "success",
                message: "Vehicle registered and linked to route.",
                vehicle: created
            });
        } catch (error) {
            if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
                return res.status(409).json({
                    status: "error",
                    message: "A vehicle with that plate number or fleet code already exists."
                });
            }
            console.error("Vehicle creation failed:", error);
            return res.status(500).json({
                status: "error",
                message: "Could not register vehicle."
            });
        }
    }
);

app.patch(
    "/api/vehicles/:id",
    authenticateToken,
    authorizeRoles("admin", "sacco_manager"),
    (req, res) => {
        const vehicleId = Number(req.params.id);
        if (!validPositiveId(vehicleId)) {
            return res.status(400).json({
                status: "error",
                message: "Invalid vehicle ID."
            });
        }

        const existing = getVehicleById.get(vehicleId);
        if (!existing) {
            return res.status(404).json({
                status: "error",
                message: "Vehicle not found."
            });
        }

        const {
            assigned_route_id,
            assigned_conductor_id,
            seat_capacity,
            model,
            status
        } = req.body || {};

        let nextRouteId = existing.assigned_route_id;
        if (assigned_route_id !== undefined) {
            if (assigned_route_id === null || assigned_route_id === "") {
                nextRouteId = null;
            } else if (!validPositiveId(assigned_route_id)) {
                return res.status(400).json({
                    status: "error",
                    message: "Invalid assigned route ID."
                });
            } else {
                const route = getRouteById.get(Number(assigned_route_id));
                if (!route) {
                    return res.status(404).json({
                        status: "error",
                        message: "Target route not found."
                    });
                }
                nextRouteId = route.id;
            }
        }

        let nextConductorId = existing.assigned_conductor_id;
        if (assigned_conductor_id !== undefined) {
            if (assigned_conductor_id === null || assigned_conductor_id === "") {
                nextConductorId = null;
            } else if (!validPositiveId(assigned_conductor_id)) {
                return res.status(400).json({
                    status: "error",
                    message: "Invalid conductor ID."
                });
            } else {
                const conductor = findUserById.get(Number(assigned_conductor_id));
                if (!conductor) {
                    return res.status(404).json({
                        status: "error",
                        message: "Conductor user not found."
                    });
                }
                nextConductorId = conductor.id;
            }
        }

        let nextCapacity = existing.seat_capacity;
        if (seat_capacity !== undefined) {
            const parsed = Number.parseInt(seat_capacity, 10);
            if (!Number.isInteger(parsed) || parsed < 4 || parsed > 100) {
                return res.status(400).json({
                    status: "error",
                    message: "Seat capacity must be between 4 and 100."
                });
            }
            nextCapacity = parsed;
        }

        let nextStatus = existing.status;
        if (status !== undefined) {
            if (!["active", "maintenance", "inactive"].includes(status)) {
                return res.status(400).json({
                    status: "error",
                    message: "Status must be active, maintenance, or inactive."
                });
            }
            nextStatus = status;
        }

        const nextModel =
            typeof model === "string" ? model.trim().slice(0, 80) : existing.model;

        db.prepare(`
            UPDATE vehicles
            SET assigned_route_id = ?,
                assigned_conductor_id = ?,
                seat_capacity = ?,
                model = ?,
                status = ?
            WHERE id = ?
        `).run(nextRouteId, nextConductorId, nextCapacity, nextModel, nextStatus, vehicleId);

        const updated = db.prepare(`
            SELECT
                v.*,
                s.sacco_name,
                r.route_name AS assigned_route_name,
                u.username AS assigned_conductor_username
            FROM vehicles v
            INNER JOIN saccos s ON s.id = v.sacco_id
            LEFT JOIN routes r ON r.id = v.assigned_route_id
            LEFT JOIN users u ON u.id = v.assigned_conductor_id
            WHERE v.id = ?
        `).get(vehicleId);

        return res.json({
            status: "success",
            message: "Vehicle updated successfully.",
            vehicle: updated
        });
    }
);


// NOTIFICATIONS


app.get("/api/notifications/unread-count", authenticateToken, (req, res) => {
    try {
        const result = db.prepare(`
            SELECT COUNT(*) AS count
            FROM notifications
            WHERE user_id = ? AND status = 'unread'
        `).get(req.user.id);

        return res.json({
            status: "success",
            unread_count: result.count
        });
    } catch (error) {
        console.error("Unread notification count failed:", error);

        return res.status(500).json({
            status: "error",
            message: "Could not retrieve unread notification count."
        });
    }
});

app.get("/api/notifications", authenticateToken, (req, res) => {
    try {
        const allowedStatuses = [
            "unread", "read", "acknowledged",
            "investigating", "resolved"
        ];

        const allowedSeverities = [
            "low", "medium", "high", "critical"
        ];

        const status = req.query.status;
        const severity = req.query.severity;

        const limit = Math.min(
            Math.max(Number.parseInt(req.query.limit, 10) || 50, 1),
            200
        );

        if (status && !allowedStatuses.includes(status)) {
            return res.status(400).json({
                status: "error",
                message: "Invalid notification status filter."
            });
        }

        if (severity && !allowedSeverities.includes(severity)) {
            return res.status(400).json({
                status: "error",
                message: "Invalid severity filter."
            });
        }

        let sql = `
            SELECT n.*,
                   t.fare AS transaction_fare,
                   t.passengers AS transaction_passengers,
                   t.paymentmethod AS payment_method,
                   t.dateTime AS transaction_date,
                   r.route_name,
                   actor.username AS actor_username
            FROM notifications n
            LEFT JOIN transactions t ON t.id = n.transaction_id
            LEFT JOIN routes r ON r.id = n.route_id
            LEFT JOIN users actor ON actor.id = n.actor_user_id
            WHERE n.user_id = ?
        `;

        const params = [req.user.id];

        if (status) {
            sql += " AND n.status = ?";
            params.push(status);
        }

        if (severity) {
            sql += " AND n.severity = ?";
            params.push(severity);
        }

        sql += " ORDER BY n.created_at DESC, n.id DESC LIMIT ?";
        params.push(limit);

        const notifications = db.prepare(sql).all(...params);

        return res.json({
            status: "success",
            count: notifications.length,
            notifications
        });
    } catch (error) {
        console.error("Notification retrieval failed:", error);

        return res.status(500).json({
            status: "error",
            message: "Could not retrieve notifications."
        });
    }
});

app.patch("/api/notifications/:id/read", authenticateToken, (req, res) => {
    const notificationId = Number(req.params.id);

    if (!validPositiveId(notificationId)) {
        return res.status(400).json({
            status: "error",
            message: "Invalid notification ID."
        });
    }

    const result = db.prepare(`
        UPDATE notifications
        SET status = CASE
                WHEN status = 'unread' THEN 'read'
                ELSE status
            END,
            read_at = COALESCE(read_at, CURRENT_TIMESTAMP)
        WHERE id = ? AND user_id = ?
    `).run(notificationId, req.user.id);

    if (!result.changes) {
        return res.status(404).json({
            status: "error",
            message: "Notification not found."
        });
    }

    return res.json({
        status: "success",
        message: "Notification marked as read."
    });
});

app.patch("/api/notifications/:id/status", authenticateToken, (req, res) => {
    const notificationId = Number(req.params.id);
    const { status } = req.body || {};

    const allowedStatuses = [
        "read", "acknowledged", "investigating", "resolved"
    ];

    if (!validPositiveId(notificationId)) {
        return res.status(400).json({
            status: "error",
            message: "Invalid notification ID."
        });
    }

    if (!allowedStatuses.includes(status)) {
        return res.status(400).json({
            status: "error",
            message: "Invalid notification status."
        });
    }

    const result = db.prepare(`
        UPDATE notifications
        SET status = ?,
            read_at = COALESCE(read_at, CURRENT_TIMESTAMP),
            acknowledged_at = CASE
                WHEN ? = 'acknowledged'
                THEN COALESCE(acknowledged_at, CURRENT_TIMESTAMP)
                ELSE acknowledged_at
            END,
            resolved_at = CASE
                WHEN ? = 'resolved'
                THEN COALESCE(resolved_at, CURRENT_TIMESTAMP)
                ELSE resolved_at
            END
        WHERE id = ? AND user_id = ?
    `).run(status, status, status, notificationId, req.user.id);

    if (!result.changes) {
        return res.status(404).json({
            status: "error",
            message: "Notification not found."
        });
    }

    return res.json({
        status: "success",
        message: `Notification marked ${status}.`
    });
});


// STAGE-BASED FARE MANAGEMENT


app.get(
    "/api/routes/:id/fares",
    authenticateToken,
    authorizeRoles("admin", "sacco_manager", "conductor"),
    (req, res) => {
        const routeId = Number(req.params.id);

        if (!validPositiveId(routeId)) {
            return res.status(400).json({
                status: "error",
                message: "Invalid route ID."
            });
        }

        const route = getRouteById.get(routeId);

        if (!route) {
            return res.status(404).json({
                status: "error",
                message: "Route not found."
            });
        }

        try {
            const fares = db.prepare(`
                SELECT
                    rf.id,
                    rf.route_id,
                    rf.boarding_stage_id,
                    rf.alighting_stage_id,
                    rf.fare,
                    rf.created_at,
                    rf.updated_at,
                    boarding.stop_name AS boarding_stage,
                    alighting.stop_name AS alighting_stage,
                    boarding.stage_order AS boarding_order,
                    alighting.stage_order AS alighting_order
                FROM route_fares rf
                INNER JOIN route_stages boarding
                    ON boarding.id = rf.boarding_stage_id
                INNER JOIN route_stages alighting
                    ON alighting.id = rf.alighting_stage_id
                WHERE rf.route_id = ?
                ORDER BY boarding.stage_order, alighting.stage_order
            `).all(routeId);

            return res.json({
                status: "success",
                route,
                count: fares.length,
                fares
            });
        } catch (error) {
            console.error("Fare retrieval failed:", error);

            return res.status(500).json({
                status: "error",
                message: "Could not retrieve route fares."
            });
        }
    }
);

app.put(
    "/api/routes/:id/fares",
    authenticateToken,
    authorizeRoles("admin", "sacco_manager", "conductor"),
    (req, res) => {
        const routeId = Number(req.params.id);

        const {
            boarding_stage_id,
            alighting_stage_id,
            fare
        } = req.body || {};

        if (!validPositiveId(routeId)) {
            return res.status(400).json({
                status: "error",
                message: "Invalid route ID."
            });
        }

        if (
            !validPositiveId(boarding_stage_id) ||
            !validPositiveId(alighting_stage_id) ||
            Number(boarding_stage_id) === Number(alighting_stage_id)
        ) {
            return res.status(400).json({
                status: "error",
                message: "Select two different valid stages."
            });
        }

        const numericFare = Number(fare);
        if (
            !Number.isFinite(numericFare) ||
            numericFare <= 0 ||
            numericFare > 100000
        ) {
            return res.status(400).json({
                status: "error",
                message: "Fare must be a positive amount not exceeding KSh 100,000."
            });
        }

        const route = getRouteById.get(routeId);

        if (!route) {
            return res.status(404).json({
                status: "error",
                message: "Route not found."
            });
        }

        if (route.status !== "active") {
            return res.status(400).json({
                status: "error",
                message: "Fares cannot be configured for an inactive route."
            });
        }

        const boardingStage = getRouteStageByRouteAndId.get(
            Number(boarding_stage_id),
            routeId
        );

        const alightingStage = getRouteStageByRouteAndId.get(
            Number(alighting_stage_id),
            routeId
        );

        if (!boardingStage || !alightingStage) {
            return res.status(400).json({
                status: "error",
                message: "Both stages must belong to the selected route."
            });
        }

        const cleanFare = roundMoney(numericFare);

        const existingFare = db.prepare(`
            SELECT id, fare
            FROM route_fares
            WHERE route_id = ?
              AND boarding_stage_id = ?
              AND alighting_stage_id = ?
        `).get(routeId, Number(boarding_stage_id), Number(alighting_stage_id));

        try {
            const saveFare = db.transaction(() => {
                if (existingFare) {
                    db.prepare(`
                        UPDATE route_fares
                        SET fare = ?,
                            updated_by_user_id = ?,
                            updated_at = CURRENT_TIMESTAMP
                        WHERE id = ?
                    `).run(cleanFare, req.user.id, existingFare.id);
                } else {
                    db.prepare(`
                        INSERT INTO route_fares (
                            route_id,
                            boarding_stage_id,
                            alighting_stage_id,
                            fare,
                            created_by_user_id,
                            updated_by_user_id
                        )
                        VALUES (?, ?, ?, ?, ?, ?)
                    `).run(
                        routeId,
                        Number(boarding_stage_id),
                        Number(alighting_stage_id),
                        cleanFare,
                        req.user.id,
                        req.user.id
                    );
                }

                db.prepare(`
                    INSERT INTO fare_change_logs (
                        route_id,
                        boarding_stage_id,
                        alighting_stage_id,
                        previous_fare,
                        new_fare,
                        action,
                        changed_by_user_id
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                `).run(
                    routeId,
                    Number(boarding_stage_id),
                    Number(alighting_stage_id),
                    existingFare ? existingFare.fare : null,
                    cleanFare,
                    existingFare ? "updated" : "created",
                    req.user.id
                );
            });

            saveFare();

            return res.json({
                status: "success",
                message: existingFare
                    ? "Stage fare updated successfully."
                    : "Stage fare configured successfully.",
                fare: {
                    route_id: routeId,
                    boarding_stage_id: Number(boarding_stage_id),
                    alighting_stage_id: Number(alighting_stage_id),
                    boarding_stage: boardingStage.stop_name,
                    alighting_stage: alightingStage.stop_name,
                    previous_fare: existingFare ? existingFare.fare : null,
                    fare: cleanFare
                }
            });
        } catch (error) {
            console.error("Fare configuration failed:", error);

            return res.status(500).json({
                status: "error",
                message: "Could not save the configured fare."
            });
        }
    }
);

app.get(
    "/api/routes/:id/fares/history",
    authenticateToken,
    authorizeRoles("admin", "sacco_manager", "conductor"),
    (req, res) => {
        const routeId = Number(req.params.id);

        if (!validPositiveId(routeId)) {
            return res.status(400).json({
                status: "error",
                message: "Invalid route ID."
            });
        }

        const route = getRouteById.get(routeId);

        if (!route) {
            return res.status(404).json({
                status: "error",
                message: "Route not found."
            });
        }

        try {
            const history = db.prepare(`
                SELECT
                    logs.*,
                    boarding.stop_name AS boarding_stage,
                    alighting.stop_name AS alighting_stage,
                    users.username AS changed_by_username
                FROM fare_change_logs logs
                INNER JOIN route_stages boarding
                    ON boarding.id = logs.boarding_stage_id
                INNER JOIN route_stages alighting
                    ON alighting.id = logs.alighting_stage_id
                LEFT JOIN users
                    ON users.id = logs.changed_by_user_id
                WHERE logs.route_id = ?
                ORDER BY logs.changed_at DESC, logs.id DESC
            `).all(routeId);

            return res.json({
                status: "success",
                route,
                count: history.length,
                history
            });
        } catch (error) {
            console.error("Fare history retrieval failed:", error);

            return res.status(500).json({
                status: "error",
                message: "Could not retrieve fare history."
            });
        }
    }
);


// TRIP MANAGEMENT (VARIABLE / CONDITION-BASED FARES + VEHICLE LINK)


app.post(
    "/api/trips",
    authenticateToken,
    authorizeRoles("conductor", "sacco_manager", "admin"),
    (req, res) => {
        const {
            route_id,
            vehicle_id,
            conductor_user_id,
            required_fare,
            fare_condition,
            fare_notes
        } = req.body || {};

        if (!validPositiveId(route_id)) {
            return res.status(400).json({
                status: "error",
                message: "A valid route is required."
            });
        }

        const route = getRouteById.get(Number(route_id));

        if (!route || route.status !== "active") {
            return res.status(400).json({
                status: "error",
                message: "The selected route is unavailable."
            });
        }

        if (
            req.user.role === "conductor" &&
            route.verification_status !== "approved"
        ) {
            return res.status(400).json({
                status: "error",
                message: "The selected route is not approved for trips."
            });
        }

        let cleanVehicleId = null;
        if (vehicle_id !== undefined && vehicle_id !== null && vehicle_id !== "") {
            if (!validPositiveId(vehicle_id)) {
                return res.status(400).json({
                    status: "error",
                    message: "Invalid vehicle ID."
                });
            }
            const vehicle = getVehicleById.get(Number(vehicle_id));
            if (!vehicle) {
                return res.status(404).json({
                    status: "error",
                    message: "Selected vehicle was not found."
                });
            }
            if (vehicle.status !== "active") {
                return res.status(400).json({
                    status: "error",
                    message: `Vehicle ${vehicle.plate_number} is currently ${vehicle.status}.`
                });
            }
            cleanVehicleId = vehicle.id;
        }

        let assignedConductorId;

        if (req.user.role === "conductor") {
            assignedConductorId = req.user.id;
        } else {
            assignedConductorId = validPositiveId(conductor_user_id)
                ? Number(conductor_user_id)
                : null;
        }

        if (assignedConductorId) {
            const conductor = findUserById.get(assignedConductorId);
            if (!conductor || conductor.role !== "conductor" || conductor.status !== "active") {
                return res.status(400).json({
                    status: "error",
                    message: "The assigned conductor does not exist or is not active."
                });
            }

            const existingTrip = db.prepare(`
                SELECT id, trip_code
                FROM trips
                WHERE assigned_conductor_user_id = ?
                  AND status = 'active'
            `).get(assignedConductorId);

            if (existingTrip) {
                return res.status(409).json({
                    status: "error",
                    message: "This conductor already has an active trip.",
                    active_trip: existingTrip
                });
            }
        }

        let cleanFare = null;
        if (required_fare !== undefined && required_fare !== null && required_fare !== "") {
            const numericFare = Number(required_fare);
            if (!Number.isFinite(numericFare) || numericFare <= 0 || numericFare > 100000) {
                return res.status(400).json({
                    status: "error",
                    message: "Required fare must be a positive amount up to KSh 100,000."
                });
            }
            cleanFare = roundMoney(numericFare);
        }

        const cleanCondition =
            typeof fare_condition === "string" && fare_condition.trim()
                ? fare_condition.trim().slice(0, 80)
                : "Standard";

        const cleanNotes =
            typeof fare_notes === "string" && fare_notes.trim()
                ? fare_notes.trim().slice(0, 250)
                : null;

        const tripCode =
            "TR-" +
            new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 14) +
            "-" +
            Math.floor(1000 + Math.random() * 9000);

        try {
            const result = db.prepare(`
                INSERT INTO trips (
                    trip_code,
                    route_id,
                    vehicle_id,
                    created_by_user_id,
                    assigned_conductor_user_id,
                    required_fare,
                    fare_condition,
                    fare_notes,
                    status
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active')
            `).run(
                tripCode,
                route.id,
                cleanVehicleId,
                req.user.id,
                assignedConductorId,
                cleanFare,
                cleanCondition,
                cleanNotes
            );

            const trip = db.prepare(`
                SELECT
                    t.*,
                    r.route_code,
                    r.route_name,
                    v.plate_number,
                    v.fleet_code,
                    u.username AS conductor_username
                FROM trips t
                INNER JOIN routes r ON r.id = t.route_id
                LEFT JOIN vehicles v ON v.id = t.vehicle_id
                LEFT JOIN users u ON u.id = t.assigned_conductor_user_id
                WHERE t.id = ?
            `).get(Number(result.lastInsertRowid));

            return res.status(201).json({
                status: "success",
                message: "Trip created successfully.",
                trip
            });
        } catch (error) {
            console.error("Trip creation failed:", error);

            return res.status(500).json({
                status: "error",
                message: "Could not create trip."
            });
        }
    }
);

app.patch(
    "/api/trips/:id/fare",
    authenticateToken,
    authorizeRoles("conductor", "sacco_manager", "admin"),
    (req, res) => {
        const tripId = Number(req.params.id);
        const { required_fare, fare_condition, fare_notes } = req.body || {};

        if (!validPositiveId(tripId)) {
            return res.status(400).json({
                status: "error",
                message: "Invalid trip ID."
            });
        }

        const numericFare = Number(required_fare);
        if (!Number.isFinite(numericFare) || numericFare <= 0 || numericFare > 100000) {
            return res.status(400).json({
                status: "error",
                message: "Required fare must be a positive amount up to KSh 100,000."
            });
        }

        const trip = db.prepare(`
            SELECT * FROM trips WHERE id = ?
        `).get(tripId);

        if (!trip) {
            return res.status(404).json({
                status: "error",
                message: "Trip not found."
            });
        }

        const cleanFare = roundMoney(numericFare);
        const cleanCondition =
            typeof fare_condition === "string" && fare_condition.trim()
                ? fare_condition.trim().slice(0, 80)
                : (trip.fare_condition || "Standard");
        const cleanNotes =
            typeof fare_notes === "string"
                ? fare_notes.trim().slice(0, 250)
                : trip.fare_notes;

        db.prepare(`
            UPDATE trips
            SET required_fare = ?,
                fare_condition = ?,
                fare_notes = ?
            WHERE id = ?
        `).run(cleanFare, cleanCondition, cleanNotes, tripId);

        const updatedTrip = db.prepare(`
            SELECT
                t.*,
                r.route_code,
                r.route_name,
                v.plate_number,
                v.fleet_code,
                u.username AS conductor_username
            FROM trips t
            INNER JOIN routes r ON r.id = t.route_id
            LEFT JOIN vehicles v ON v.id = t.vehicle_id
            LEFT JOIN users u ON u.id = t.assigned_conductor_user_id
            WHERE t.id = ?
        `).get(tripId);

        return res.json({
            status: "success",
            message: "Trip fare updated successfully.",
            trip: updatedTrip
        });
    }
);

app.get(
    "/api/trips/active",
    authenticateToken,
    authorizeRoles("conductor", "sacco_manager", "admin"),
    (req, res) => {
        try {
            let sql = `
                SELECT
                    t.id,
                    t.trip_code,
                    t.route_id,
                    t.vehicle_id,
                    t.created_by_user_id,
                    t.assigned_conductor_user_id,
                    t.required_fare,
                    t.fare_condition,
                    t.fare_notes,
                    t.status,
                    t.started_at,
                    r.route_code,
                    r.route_name,
                    r.sacco_id,
                    s.sacco_name,
                    v.plate_number,
                    v.fleet_code,
                    u.username AS conductor_username
                FROM trips t
                INNER JOIN routes r ON r.id = t.route_id
                INNER JOIN saccos s ON s.id = r.sacco_id
                LEFT JOIN vehicles v ON v.id = t.vehicle_id
                LEFT JOIN users u ON u.id = t.assigned_conductor_user_id
                WHERE t.status = 'active'
            `;

            const params = [];

            if (req.user.role === "conductor") {
                sql += " AND (t.assigned_conductor_user_id = ? OR t.assigned_conductor_user_id IS NULL)";
                params.push(req.user.id);
            }

            sql += " ORDER BY t.started_at DESC, t.id DESC";

            const trips = db.prepare(sql).all(...params);

            return res.json({
                status: "success",
                count: trips.length,
                trips
            });
        } catch (error) {
            console.error("Active trip retrieval failed:", error);

            return res.status(500).json({
                status: "error",
                message: "Could not retrieve active trips."
            });
        }
    }
);

app.patch(
    "/api/trips/:id/complete",
    authenticateToken,
    authorizeRoles("conductor", "sacco_manager", "admin"),
    (req, res) => {
        const tripId = Number(req.params.id);

        if (!validPositiveId(tripId)) {
            return res.status(400).json({
                status: "error",
                message: "Invalid trip ID."
            });
        }

        const trip = db.prepare(`
            SELECT t.*, r.sacco_id
            FROM trips t
            INNER JOIN routes r ON r.id = t.route_id
            WHERE t.id = ?
        `).get(tripId);

        if (!trip) {
            return res.status(404).json({
                status: "error",
                message: "Trip not found."
            });
        }

        if (trip.status !== "active") {
            return res.status(400).json({
                status: "error",
                message: "This trip is already completed."
            });
        }

        try {
            db.prepare(`
                UPDATE trips
                SET status = 'completed',
                    completed_at = CURRENT_TIMESTAMP
                WHERE id = ?
            `).run(tripId);

            return res.json({
                status: "success",
                message: "Trip completed successfully.",
                trip_id: tripId
            });
        } catch (error) {
            console.error("Trip completion failed:", error);

            return res.status(500).json({
                status: "error",
                message: "Could not complete trip."
            });
        }
    }
);


// SACCO & ROUTE MANAGEMENT


app.get(
    "/api/saccos",
    authenticateToken,
    authorizeRoles("admin", "sacco_manager", "conductor"),
    (req, res) => {
        try {
            const saccos = db.prepare(`
                SELECT id, sacco_code, sacco_name, county,
                       status, created_at
                FROM saccos
                ORDER BY sacco_name ASC
            `).all();

            return res.json({
                status: "success",
                count: saccos.length,
                saccos
            });
        } catch (error) {
            console.error("SACCO retrieval failed:", error);

            return res.status(500).json({
                status: "error",
                message: "Could not retrieve SACCO records."
            });
        }
    }
);

app.post(
    "/api/saccos",
    authenticateToken,
    authorizeRoles("admin"),
    (req, res) => {
        const { sacco_code, sacco_name, county } = req.body || {};

        if (
            typeof sacco_code !== "string" ||
            typeof sacco_name !== "string" ||
            typeof county !== "string" ||
            !/^[A-Z0-9-]{3,20}$/.test(sacco_code.trim()) ||
            !sacco_name.trim() ||
            sacco_name.trim().length > 100 ||
            !county.trim() ||
            county.trim().length > 100
        ) {
            return res.status(400).json({
                status: "error",
                message: "Invalid SACCO registration details."
            });
        }

        try {
            const result = db.prepare(`
                INSERT INTO saccos (sacco_code, sacco_name, county)
                VALUES (?, ?, ?)
            `).run(
                sacco_code.trim(),
                sacco_name.trim(),
                county.trim()
            );

            return res.status(201).json({
                status: "success",
                message: "SACCO registered successfully.",
                sacco: {
                    id: result.lastInsertRowid,
                    sacco_code: sacco_code.trim(),
                    sacco_name: sacco_name.trim(),
                    county: county.trim(),
                    status: "active"
                }
            });
        } catch (error) {
            if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
                return res.status(409).json({
                    status: "error",
                    message: "SACCO code already exists."
                });
            }

            console.error("SACCO registration failed:", error);

            return res.status(500).json({
                status: "error",
                message: "Could not register SACCO."
            });
        }
    }
);

app.get(
    "/api/routes",
    authenticateToken,
    authorizeRoles("admin", "sacco_manager", "conductor"),
    (req, res) => {
        try {
            const routes = db.prepare(`
                SELECT
                    routes.id,
                    routes.route_code,
                    routes.sacco_id,
                    routes.route_name,
                    routes.origin,
                    routes.destination,
                    routes.status,
                    routes.verification_status,
                    routes.created_at,
                    saccos.sacco_name,
                    saccos.sacco_code,
                    (SELECT COUNT(*) FROM vehicles v WHERE v.assigned_route_id = routes.id) AS assigned_vehicles_count
                FROM routes
                INNER JOIN saccos
                    ON routes.sacco_id = saccos.id
                ORDER BY routes.route_name ASC
            `).all();

            return res.json({
                status: "success",
                count: routes.length,
                routes
            });
        } catch (error) {
            console.error("Route retrieval failed:", error);

            return res.status(500).json({
                status: "error",
                message: "Could not retrieve route records."
            });
        }
    }
);

app.post(
    "/api/routes",
    authenticateToken,
    authorizeRoles("admin", "sacco_manager", "conductor"),
    (req, res) => {
        const {
            route_code,
            sacco_id,
            route_name,
            origin,
            destination,
            stages
        } = req.body || {};

        let targetSaccoId = Number(sacco_id);
        if (!validPositiveId(targetSaccoId) && req.user.sacco_id) {
            targetSaccoId = Number(req.user.sacco_id);
        }
        if (!validPositiveId(targetSaccoId) && nyekicha) {
            targetSaccoId = Number(nyekicha.id);
        }

        if (
            typeof route_code !== "string" ||
            !/^[A-Z0-9-]{3,20}$/.test(route_code.trim()) ||
            !validPositiveId(targetSaccoId) ||
            typeof route_name !== "string" ||
            !route_name.trim() ||
            route_name.trim().length > 150 ||
            typeof origin !== "string" ||
            !origin.trim() ||
            origin.trim().length > 100 ||
            typeof destination !== "string" ||
            !destination.trim() ||
            destination.trim().length > 100
        ) {
            return res.status(400).json({
                status: "error",
                message: "Invalid route registration details."
            });
        }

        const saccoExists = db.prepare(`
            SELECT id FROM saccos WHERE id = ?
        `).get(targetSaccoId);

        if (!saccoExists) {
            return res.status(404).json({
                status: "error",
                message: "Selected SACCO does not exist."
            });
        }

        try {
            const initialVerification = req.user.role === "admin" ? "approved" : "pending";

            const createRouteTx = db.transaction(() => {
                const result = db.prepare(`
                    INSERT INTO routes (
                        route_code, sacco_id, route_name, origin, destination, verification_status
                    )
                    VALUES (?, ?, ?, ?, ?, ?)
                `).run(
                    route_code.trim(),
                    targetSaccoId,
                    route_name.trim(),
                    origin.trim(),
                    destination.trim(),
                    initialVerification
                );

                const newRouteId = Number(result.lastInsertRowid);
                const stageList = Array.isArray(stages) && stages.length >= 2
                    ? stages.map(s => String(s || "").trim()).filter(Boolean)
                    : [origin.trim(), destination.trim()];

                stageList.forEach((stopName, index) => {
                    insertStage.run(newRouteId, index + 1, stopName);
                });

                return newRouteId;
            });

            const routeId = createRouteTx();

            return res.status(201).json({
                status: "success",
                message: "Route registered successfully.",
                route: db.prepare("SELECT * FROM routes WHERE id = ?").get(routeId)
            });
        } catch (error) {
            if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
                return res.status(409).json({
                    status: "error",
                    message: "Route code already exists."
                });
            }

            console.error("Route registration failed:", error);

            return res.status(500).json({
                status: "error",
                message: "Could not register route."
            });
        }
    }
);

app.get(
    "/api/routes/:id/stages",
    authenticateToken,
    authorizeRoles("admin", "sacco_manager", "conductor"),
    (req, res) => {
        const routeId = Number(req.params.id);

        if (!validPositiveId(routeId)) {
            return res.status(400).json({
                success: false,
                message: "Invalid route ID."
            });
        }

        const route = db.prepare(`
            SELECT * FROM routes WHERE id = ?
        `).get(routeId);

        if (!route) {
            return res.status(404).json({
                success: false,
                message: "Route not found."
            });
        }

        const stages = db.prepare(`
            SELECT id, route_id, stage_order, stop_name, created_at
            FROM route_stages
            WHERE route_id = ?
            ORDER BY stage_order ASC
        `).all(routeId);

        return res.json({
            success: true,
            route,
            total_stages: stages.length,
            stages
        });
    }
);

app.post(
    "/api/routes/:id/stages",
    authenticateToken,
    authorizeRoles("admin", "sacco_manager", "conductor"),
    (req, res) => {
        const routeId = Number(req.params.id);
        const { stop_name, stage_order } = req.body || {};

        if (!validPositiveId(routeId)) {
            return res.status(400).json({
                status: "error",
                message: "Invalid route ID."
            });
        }

        const route = getRouteById.get(routeId);
        if (!route) {
            return res.status(404).json({
                status: "error",
                message: "Route not found."
            });
        }

        if (typeof stop_name !== "string" || !stop_name.trim()) {
            return res.status(400).json({
                status: "error",
                message: "Stage stop name is required."
            });
        }

        const maxOrderRow = db.prepare(`
            SELECT COALESCE(MAX(stage_order), 0) AS max_order
            FROM route_stages
            WHERE route_id = ?
        `).get(routeId);

        const nextOrder =
            Number.isInteger(Number(stage_order)) && Number(stage_order) > 0
                ? Number(stage_order)
                : Number(maxOrderRow.max_order) + 1;

        try {
            const result = insertStage.run(routeId, nextOrder, stop_name.trim());
            const stage = db.prepare("SELECT * FROM route_stages WHERE id = ?").get(Number(result.lastInsertRowid));
            return res.status(201).json({
                status: "success",
                message: "Route stage added.",
                stage
            });
        } catch (error) {
            if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
                return res.status(409).json({
                    status: "error",
                    message: "A stage with that order already exists on this route."
                });
            }
            console.error("Stage creation failed:", error);
            return res.status(500).json({
                status: "error",
                message: "Could not add stage."
            });
        }
    }
);


// TRANSACTION CREATION & RETRIEVAL

const findTransaction = db.prepare(`
    SELECT * FROM transactions WHERE id = ?
`);

const insertTransaction = db.prepare(`
    INSERT INTO transactions (
        id,
        fare,
        passengers,
        total,
        paymentmethod,
        route,
        status,
        dateTime,
        route_id,
        boarding_stage_id,
        alighting_stage_id,
        created_by_user_id,
        trip_id,
        vehicle_id,
        expected_total,
        amount_received,
        mpesa_receipt_number,
        phone_number
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

const getAllTransactions = db.prepare(`
    SELECT
        t.id,
        t.fare,
        t.passengers,
        t.total,
        t.paymentmethod,
        t.status,
        t.dateTime,
        t.route,
        t.route_id,
        t.boarding_stage_id,
        t.alighting_stage_id,
        t.created_by_user_id,
        t.trip_id,
        t.vehicle_id,
        v.plate_number,
        t.expected_total,
        t.amount_received,
        t.mpesa_receipt_number,
        t.phone_number
    FROM transactions t
    LEFT JOIN vehicles v ON v.id = t.vehicle_id
    ORDER BY t.rowid ASC
`);

const getTransactionCount = db.prepare(`
    SELECT COUNT(*) AS count FROM transactions
`);

function recordFareTransaction({
    id,
    passengers,
    fare,
    total,
    amount_received,
    paymentmethod,
    dateTime,
    route_id,
    boarding_stage_id,
    alighting_stage_id,
    trip_id,
    vehicle_id,
    actorUser,
    mpesaReceiptNumber = null,
    phoneNumber = null
}) {
    const transactionId = String(id).trim();
    const passengerCount = Number(passengers);

    if (
        !transactionId ||
        !Number.isInteger(passengerCount) ||
        passengerCount < 1 ||
        typeof paymentmethod !== "string" ||
        !paymentmethod.trim()
    ) {
        return {
            ok: false,
            httpStatus: 400,
            body: {
                status: "error",
                message: "Invalid transaction details."
            }
        };
    }

    if (
        !validPositiveId(route_id) ||
        !validPositiveId(boarding_stage_id) ||
        !validPositiveId(alighting_stage_id)
    ) {
        return {
            ok: false,
            httpStatus: 400,
            body: {
                status: "error",
                message: "Valid route, boarding stage, and alighting stage IDs are required."
            }
        };
    }

    if (Number(boarding_stage_id) === Number(alighting_stage_id)) {
        return {
            ok: false,
            httpStatus: 400,
            body: {
                status: "error",
                message: "Boarding and alighting stages must be different."
            }
        };
    }

    const selectedRoute = getRouteById.get(Number(route_id));
    if (!selectedRoute || selectedRoute.status !== "active") {
        return {
            ok: false,
            httpStatus: 400,
            body: {
                status: "error",
                message: "Selected route is unavailable."
            }
        };
    }

    if (actorUser.role === "conductor" && selectedRoute.verification_status !== "approved") {
        return {
            ok: false,
            httpStatus: 400,
            body: {
                status: "error",
                message: "Selected route is not approved for fare collection."
            }
        };
    }

    const boardingStage = getRouteStageByRouteAndId.get(
        Number(boarding_stage_id),
        Number(route_id)
    );
    const alightingStage = getRouteStageByRouteAndId.get(
        Number(alighting_stage_id),
        Number(route_id)
    );

    if (!boardingStage || !alightingStage) {
        return {
            ok: false,
            httpStatus: 400,
            body: {
                status: "error",
                message: "Both stages must belong to the selected route."
            }
        };
    }

    let selectedTrip = null;
    if (trip_id !== undefined && trip_id !== null && trip_id !== "") {
        if (!validPositiveId(trip_id)) {
            return {
                ok: false,
                httpStatus: 400,
                body: {
                    status: "error",
                    message: "Invalid trip ID."
                }
            };
        }
        selectedTrip = db.prepare(`
            SELECT t.*, r.route_name, r.sacco_id
            FROM trips t
            INNER JOIN routes r ON r.id = t.route_id
            WHERE t.id = ?
        `).get(Number(trip_id));

        if (!selectedTrip) {
            return {
                ok: false,
                httpStatus: 404,
                body: {
                    status: "error",
                    message: "Selected trip was not found."
                }
            };
        }
    }

    let resolvedVehicleId = null;
    if (vehicle_id !== undefined && vehicle_id !== null && vehicle_id !== "") {
        if (!validPositiveId(vehicle_id)) {
            return {
                ok: false,
                httpStatus: 400,
                body: {
                    status: "error",
                    message: "Invalid vehicle ID."
                }
            };
        }
        const vehicle = getVehicleById.get(Number(vehicle_id));
        if (!vehicle) {
            return {
                ok: false,
                httpStatus: 404,
                body: {
                    status: "error",
                    message: "Selected vehicle was not found."
                }
            };
        }
        resolvedVehicleId = vehicle.id;
    } else if (selectedTrip && selectedTrip.vehicle_id) {
        resolvedVehicleId = selectedTrip.vehicle_id;
    }

    const configuredFare = db.prepare(`
        SELECT fare
        FROM route_fares
        WHERE route_id = ?
          AND boarding_stage_id = ?
          AND alighting_stage_id = ?
    `).get(Number(route_id), Number(boarding_stage_id), Number(alighting_stage_id));

    let rawRequiredFare = null;
    let fareSource = "trip_custom_fare";

    if (fare !== undefined && fare !== null && fare !== "" && Number(fare) > 0) {
        rawRequiredFare = Number(fare);
        fareSource = "condition_or_manual_fare";
    } else if (selectedTrip && selectedTrip.required_fare !== null && Number(selectedTrip.required_fare) > 0) {
        rawRequiredFare = Number(selectedTrip.required_fare);
        fareSource = `trip_fare:${selectedTrip.fare_condition || "Standard"}`;
    } else if (configuredFare && Number(configuredFare.fare) > 0) {
        rawRequiredFare = Number(configuredFare.fare);
        fareSource = "configured_stage_fare";
    }

    if (!Number.isFinite(rawRequiredFare) || rawRequiredFare <= 0) {
        return {
            ok: false,
            httpStatus: 400,
            body: {
                status: "error",
                message: "Please enter the required fare per passenger for this trip/journey."
            }
        };
    }

    const requiredFarePerPassenger = roundMoney(rawRequiredFare);
    const expectedAmount = roundMoney(requiredFarePerPassenger * passengerCount);

    const actualInput =
        amount_received !== undefined && amount_received !== null && amount_received !== ""
            ? Number(amount_received)
            : Number(total);

    if (!Number.isFinite(actualInput) || actualInput < 0) {
        return {
            ok: false,
            httpStatus: 400,
            body: {
                status: "error",
                message: "Amount paid/collected must be a valid non-negative number."
            }
        };
    }

    const recordedAmount = roundMoney(actualInput);
    const shortfall = roundMoney(Math.max(0, expectedAmount - recordedAmount));

    const transactionStatus =
        recordedAmount === 0
            ? "Unpaid"
            : recordedAmount < expectedAmount
                ? "Underpaid"
                : "Paid";

    const transaction = {
        id: transactionId,
        fare: requiredFarePerPassenger,
        passengers: passengerCount,
        total: recordedAmount,
        amount_received: recordedAmount,
        expected_total: expectedAmount,
        paymentmethod: paymentmethod.trim(),
        route: selectedRoute.route_name,
        status: transactionStatus,
        dateTime:
            typeof dateTime === "string" && dateTime.trim()
                ? dateTime
                : new Date().toISOString(),
        route_id: selectedRoute.id,
        boarding_stage_id: boardingStage.id,
        alighting_stage_id: alightingStage.id,
        trip_id: selectedTrip ? selectedTrip.id : null,
        vehicle_id: resolvedVehicleId,
        created_by_user_id: actorUser.id,
        mpesa_receipt_number: mpesaReceiptNumber || null,
        phone_number: phoneNumber || null
    };

    const existingTransaction = findTransaction.get(transactionId);
    if (existingTransaction) {
        return {
            ok: true,
            httpStatus: 200,
            body: {
                status: "success",
                message: "Transaction already recorded.",
                count: getTransactionCount.get().count,
                transaction: existingTransaction,
                duplicate: true
            }
        };
    }

    insertTransaction.run(
        transaction.id,
        transaction.fare,
        transaction.passengers,
        transaction.total,
        transaction.paymentmethod,
        transaction.route,
        transaction.status,
        transaction.dateTime,
        transaction.route_id,
        transaction.boarding_stage_id,
        transaction.alighting_stage_id,
        actorUser.id,
        transaction.trip_id,
        transaction.vehicle_id,
        transaction.expected_total,
        transaction.amount_received,
        transaction.mpesa_receipt_number,
        transaction.phone_number
    );

    let notificationsCreated = 0;

    if (shortfall > 0) {
        const conditionLabel = selectedTrip?.fare_condition || "Trip Fare";
        try {
            notificationsCreated = createDiscrepancyNotifications({
                eventKey: `fare-shortfall:${transactionId}`,
                transactionId,
                actorUserId: actorUser.id,
                routeId: selectedRoute.id,
                notificationType: "trip_underpayment",
                severity: shortfall >= expectedAmount * 0.5 ? "critical" : "high",
                title: "Underpayment alert: Required fare not met",
                message:
                    `${boardingStage.stop_name} → ${alightingStage.stop_name} (${conditionLabel}): ` +
                    `required KSh ${expectedAmount.toFixed(2)} for ${passengerCount} passenger(s), ` +
                    `but KSh ${recordedAmount.toFixed(2)} was paid. Shortfall: KSh ${shortfall.toFixed(2)}.`,
                expectedAmount,
                recordedAmount,
                differenceAmount: shortfall,
                verificationSource: fareSource
            });
        } catch (notificationError) {
            console.error("Could not create underpayment notification:", notificationError);
        }
    }

    return {
        ok: true,
        httpStatus: 201,
        body: {
            status: "success",
            message:
                shortfall > 0
                    ? `Transaction saved with a shortfall of KSh ${shortfall.toFixed(2)}. Alert sent to Notification Centre.`
                    : "Fare transaction saved successfully.",
            count: getTransactionCount.get().count,
            transaction: {
                ...transaction,
                shortfall
            },
            discrepancy_detected: shortfall > 0,
            notifications_created: notificationsCreated,
            duplicate: false
        }
    };
}

app.post(
    "/api/transactions",
    authenticateToken,
    authorizeRoles("conductor", "sacco_manager", "admin"),
    (req, res) => {
        try {
            const payload = req.body || {};
            const result = recordFareTransaction({
                ...payload,
                actorUser: req.user
            });
            return res.status(result.httpStatus).json(result.body);
        } catch (error) {
            console.error("Transaction creation error:", error);
            return res.status(500).json({
                status: "error",
                message: "Failed to save transaction."
            });
        }
    }
);

app.get(
    "/api/transactions",
    authenticateToken,
    authorizeRoles("conductor", "sacco_manager", "admin"),
    (req, res) => {
        try {
            const transactions = getAllTransactions.all();

            return res.json({
                status: "success",
                count: transactions.length,
                transactions
            });
        } catch (error) {
            console.error("Database read failed:", error);

            return res.status(500).json({
                status: "error",
                message: "Could not retrieve transactions."
            });
        }
    }
);


// EXPENSE MANAGEMENT


const EXPENSE_CATEGORIES = [
    "Fuel",
    "Maintenance",
    "Crew Allowance",
    "SACCO Fee",
    "Insurance & Licensing",
    "Other"
];

app.get(
    "/api/expenses",
    authenticateToken,
    authorizeRoles("admin", "sacco_manager", "conductor"),
    (req, res) => {
        try {
            let sql = `
                SELECT
                    e.*,
                    v.plate_number,
                    v.fleet_code,
                    r.route_name,
                    u.username AS recorded_by_username
                FROM expenses e
                LEFT JOIN vehicles v ON v.id = e.vehicle_id
                LEFT JOIN routes r ON r.id = e.route_id
                LEFT JOIN users u ON u.id = e.recorded_by_user_id
                WHERE 1 = 1
            `;
            const params = [];

            if (validPositiveId(req.query.vehicle_id)) {
                sql += " AND e.vehicle_id = ?";
                params.push(Number(req.query.vehicle_id));
            }
            if (validPositiveId(req.query.route_id)) {
                sql += " AND e.route_id = ?";
                params.push(Number(req.query.route_id));
            }
            if (req.query.category && EXPENSE_CATEGORIES.includes(req.query.category)) {
                sql += " AND e.category = ?";
                params.push(req.query.category);
            }
            if (isValidDateString(req.query.start_date)) {
                sql += " AND substr(e.expense_date, 1, 10) >= ?";
                params.push(req.query.start_date.trim());
            }
            if (isValidDateString(req.query.end_date)) {
                sql += " AND substr(e.expense_date, 1, 10) <= ?";
                params.push(req.query.end_date.trim());
            }

            sql += " ORDER BY e.expense_date DESC, e.id DESC";

            const expenses = db.prepare(sql).all(...params);
            const totalExpenses = roundMoney(
                expenses.reduce((sum, item) => sum + Number(item.amount || 0), 0)
            );

            return res.json({
                status: "success",
                count: expenses.length,
                total_expenses: totalExpenses,
                expenses
            });
        } catch (error) {
            console.error("Expense retrieval failed:", error);
            return res.status(500).json({
                status: "error",
                message: "Could not retrieve expenses."
            });
        }
    }
);

app.post(
    "/api/expenses",
    authenticateToken,
    authorizeRoles("admin", "sacco_manager", "conductor"),
    (req, res) => {
        const {
            vehicle_id,
            route_id,
            trip_id,
            category,
            amount,
            payment_method,
            receipt_ref,
            description,
            expense_date
        } = req.body || {};

        if (!EXPENSE_CATEGORIES.includes(category)) {
            return res.status(400).json({
                status: "error",
                message: `Expense category must be one of: ${EXPENSE_CATEGORIES.join(", ")}.`
            });
        }

        const numericAmount = Number(amount);
        if (!Number.isFinite(numericAmount) || numericAmount <= 0 || numericAmount > 5000000) {
            return res.status(400).json({
                status: "error",
                message: "Enter a valid expense amount greater than 0."
            });
        }

        let cleanVehicleId = null;
        if (vehicle_id !== undefined && vehicle_id !== null && vehicle_id !== "") {
            if (!validPositiveId(vehicle_id)) {
                return res.status(400).json({
                    status: "error",
                    message: "Invalid vehicle ID."
                });
            }
            const vehicle = getVehicleById.get(Number(vehicle_id));
            if (!vehicle) {
                return res.status(404).json({
                    status: "error",
                    message: "Vehicle not found."
                });
            }
            cleanVehicleId = vehicle.id;
        }

        let cleanRouteId = null;
        if (route_id !== undefined && route_id !== null && route_id !== "") {
            if (!validPositiveId(route_id)) {
                return res.status(400).json({
                    status: "error",
                    message: "Invalid route ID."
                });
            }
            const route = getRouteById.get(Number(route_id));
            if (!route) {
                return res.status(404).json({
                    status: "error",
                    message: "Route not found."
                });
            }
            cleanRouteId = route.id;
        } else if (cleanVehicleId) {
            const v = getVehicleById.get(cleanVehicleId);
            if (v && v.assigned_route_id) cleanRouteId = v.assigned_route_id;
        }

        const cleanDate = isValidDateString(expense_date)
            ? expense_date.trim()
            : new Date().toISOString().slice(0, 10);

        const cleanPaymentMethod =
            typeof payment_method === "string" && payment_method.trim()
                ? payment_method.trim().slice(0, 40)
                : "Cash";

        const cleanReceiptRef =
            typeof receipt_ref === "string" && receipt_ref.trim()
                ? receipt_ref.trim().slice(0, 80)
                : null;

        const cleanDescription =
            typeof description === "string" && description.trim()
                ? description.trim().slice(0, 250)
                : null;

        const expenseCode =
            "EXP-" +
            new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 14) +
            "-" +
            Math.floor(1000 + Math.random() * 9000);

        try {
            const result = db.prepare(`
                INSERT INTO expenses (
                    expense_code,
                    vehicle_id,
                    route_id,
                    trip_id,
                    category,
                    amount,
                    payment_method,
                    receipt_ref,
                    description,
                    expense_date,
                    recorded_by_user_id
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
                expenseCode,
                cleanVehicleId,
                cleanRouteId,
                validPositiveId(trip_id) ? Number(trip_id) : null,
                category,
                roundMoney(numericAmount),
                cleanPaymentMethod,
                cleanReceiptRef,
                cleanDescription,
                cleanDate,
                req.user.id
            );

            const expense = db.prepare(`
                SELECT
                    e.*,
                    v.plate_number,
                    r.route_name,
                    u.username AS recorded_by_username
                FROM expenses e
                LEFT JOIN vehicles v ON v.id = e.vehicle_id
                LEFT JOIN routes r ON r.id = e.route_id
                LEFT JOIN users u ON u.id = e.recorded_by_user_id
                WHERE e.id = ?
            `).get(Number(result.lastInsertRowid));

            return res.status(201).json({
                status: "success",
                message: "Expense recorded successfully.",
                expense
            });
        } catch (error) {
            console.error("Expense creation failed:", error);
            return res.status(500).json({
                status: "error",
                message: "Could not record expense."
            });
        }
    }
);

app.delete(
    "/api/expenses/:id",
    authenticateToken,
    authorizeRoles("admin", "sacco_manager"),
    (req, res) => {
        const expenseId = Number(req.params.id);
        if (!validPositiveId(expenseId)) {
            return res.status(400).json({
                status: "error",
                message: "Invalid expense ID."
            });
        }
        const info = db.prepare("DELETE FROM expenses WHERE id = ?").run(expenseId);
        if (!info.changes) {
            return res.status(404).json({
                status: "error",
                message: "Expense not found."
            });
        }
        return res.json({
            status: "success",
            message: "Expense deleted.",
            deletedId: expenseId
        });
    }
);


// FINANCIAL RECONCILIATION & ACCOUNTABILITY


function computeReconciliationBaseline({ date, vehicleId, routeId, tripId }) {
    const conditions = [];
    const params = [];

    if (isValidDateString(date)) {
        conditions.push("substr(t.dateTime, 1, 10) = ?");
        params.push(date.trim());
    }
    if (validPositiveId(vehicleId)) {
        conditions.push("t.vehicle_id = ?");
        params.push(Number(vehicleId));
    }
    if (validPositiveId(routeId)) {
        conditions.push("t.route_id = ?");
        params.push(Number(routeId));
    }
    if (validPositiveId(tripId)) {
        conditions.push("t.trip_id = ?");
        params.push(Number(tripId));
    }

    const whereClause = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

    const txSummary = db.prepare(`
        SELECT
            COUNT(*) AS transaction_count,
            COALESCE(SUM(COALESCE(t.expected_total, t.fare * t.passengers)), 0) AS expected_fare_total,
            COALESCE(SUM(COALESCE(t.amount_received, t.total)), 0) AS recorded_total,
            COALESCE(SUM(CASE WHEN LOWER(t.paymentmethod) LIKE '%cash%' THEN COALESCE(t.amount_received, t.total) ELSE 0 END), 0) AS recorded_cash_total,
            COALESCE(SUM(CASE WHEN LOWER(t.paymentmethod) LIKE '%mpesa%' OR LOWER(t.paymentmethod) LIKE '%m-pesa%' THEN COALESCE(t.amount_received, t.total) ELSE 0 END), 0) AS recorded_mpesa_total
        FROM transactions t
        ${whereClause}
    `).get(...params);

    const mpesaConditions = ["status = 'completed'"];
    const mpesaParams = [];
    if (isValidDateString(date)) {
        mpesaConditions.push("substr(created_at, 1, 10) = ?");
        mpesaParams.push(date.trim());
    }
    if (validPositiveId(vehicleId)) {
        mpesaConditions.push("vehicle_id = ?");
        mpesaParams.push(Number(vehicleId));
    }
    if (validPositiveId(routeId)) {
        mpesaConditions.push("route_id = ?");
        mpesaParams.push(Number(routeId));
    }
    if (validPositiveId(tripId)) {
        mpesaConditions.push("trip_id = ?");
        mpesaParams.push(Number(tripId));
    }

    const mpesaSummary = db.prepare(`
        SELECT
            COUNT(*) AS completed_mpesa_count,
            COALESCE(SUM(amount), 0) AS verified_mpesa_total
        FROM mpesa_payments
        WHERE ${mpesaConditions.join(" AND ")}
    `).get(...mpesaParams);

    return {
        transaction_count: Number(txSummary.transaction_count || 0),
        expected_fare_total: roundMoney(txSummary.expected_fare_total || 0),
        recorded_total: roundMoney(txSummary.recorded_total || 0),
        recorded_cash_total: roundMoney(txSummary.recorded_cash_total || 0),
        recorded_mpesa_total: roundMoney(txSummary.recorded_mpesa_total || 0),
        completed_mpesa_count: Number(mpesaSummary.completed_mpesa_count || 0),
        verified_mpesa_total: roundMoney(mpesaSummary.verified_mpesa_total || 0)
    };
}

app.get(
    "/api/reconciliations/preview",
    authenticateToken,
    authorizeRoles("admin", "sacco_manager", "conductor"),
    (req, res) => {
        try {
            const baseline = computeReconciliationBaseline({
                date: req.query.date,
                vehicleId: req.query.vehicle_id,
                routeId: req.query.route_id,
                tripId: req.query.trip_id
            });

            return res.json({
                status: "success",
                preview: baseline
            });
        } catch (error) {
            console.error("Reconciliation preview failed:", error);
            return res.status(500).json({
                status: "error",
                message: "Could not compute reconciliation preview."
            });
        }
    }
);

app.post(
    "/api/reconciliations",
    authenticateToken,
    authorizeRoles("admin", "sacco_manager"),
    (req, res) => {
        const {
            reconciliation_date,
            vehicle_id,
            route_id,
            trip_id,
            conductor_user_id,
            actual_cash_remitted,
            verified_mpesa_total,
            notes
        } = req.body || {};

        const cleanDate = isValidDateString(reconciliation_date)
            ? reconciliation_date.trim()
            : new Date().toISOString().slice(0, 10);

        const cashRemittedNum = Number(actual_cash_remitted);
        if (!Number.isFinite(cashRemittedNum) || cashRemittedNum < 0) {
            return res.status(400).json({
                status: "error",
                message: "Actual cash remitted must be a valid non-negative number."
            });
        }

        const baseline = computeReconciliationBaseline({
            date: cleanDate,
            vehicleId: vehicle_id,
            routeId: route_id,
            tripId: trip_id
        });

        const cleanCashRemitted = roundMoney(cashRemittedNum);
        const cleanVerifiedMpesa =
            verified_mpesa_total !== undefined && verified_mpesa_total !== null && verified_mpesa_total !== "" && Number(verified_mpesa_total) >= 0
                ? roundMoney(Number(verified_mpesa_total))
                : baseline.verified_mpesa_total;

        const totalAccountedFor = roundMoney(cleanCashRemitted + cleanVerifiedMpesa);
        const varianceAmount = roundMoney(totalAccountedFor - baseline.expected_fare_total);

        const reconStatus =
            Math.abs(varianceAmount) < 0.01
                ? "balanced"
                : varianceAmount < 0
                    ? "shortage"
                    : "overage";

        const reconCode =
            "REC-" +
            new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 14) +
            "-" +
            Math.floor(1000 + Math.random() * 9000);

        try {
            const result = db.prepare(`
                INSERT INTO reconciliations (
                    reconciliation_code,
                    reconciliation_date,
                    vehicle_id,
                    route_id,
                    trip_id,
                    conductor_user_id,
                    expected_fare_total,
                    recorded_mpesa_total,
                    verified_mpesa_total,
                    recorded_cash_total,
                    actual_cash_remitted,
                    variance_amount,
                    status,
                    notes,
                    reconciled_by_user_id
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
                reconCode,
                cleanDate,
                validPositiveId(vehicle_id) ? Number(vehicle_id) : null,
                validPositiveId(route_id) ? Number(route_id) : null,
                validPositiveId(trip_id) ? Number(trip_id) : null,
                validPositiveId(conductor_user_id) ? Number(conductor_user_id) : null,
                baseline.expected_fare_total,
                baseline.recorded_mpesa_total,
                cleanVerifiedMpesa,
                baseline.recorded_cash_total,
                cleanCashRemitted,
                varianceAmount,
                reconStatus,
                typeof notes === "string" && notes.trim() ? notes.trim().slice(0, 300) : null,
                req.user.id
            );

            if (varianceAmount < -0.01) {
                const shortage = Math.abs(varianceAmount);
                createDiscrepancyNotifications({
                    eventKey: `reconciliation-shortage:${reconCode}`,
                    actorUserId: validPositiveId(conductor_user_id) ? Number(conductor_user_id) : req.user.id,
                    routeId: validPositiveId(route_id) ? Number(route_id) : null,
                    notificationType: "reconciliation_shortage",
                    severity: shortage >= 500 ? "critical" : "high",
                    title: `Reconciliation shortage detected (${reconCode})`,
                    message:
                        `Date ${cleanDate}: Expected KSh ${baseline.expected_fare_total.toFixed(2)}, ` +
                        `accounted KSh ${totalAccountedFor.toFixed(2)} ` +
                        `(Cash remitted KSh ${cleanCashRemitted.toFixed(2)} + M-Pesa KSh ${cleanVerifiedMpesa.toFixed(2)}). ` +
                        `Shortage: KSh ${shortage.toFixed(2)}.`,
                    expectedAmount: baseline.expected_fare_total,
                    recordedAmount: totalAccountedFor,
                    verifiedAmount: cleanVerifiedMpesa,
                    differenceAmount: shortage,
                    verificationSource: "financial_reconciliation"
                });
            }

            const saved = db.prepare(`
                SELECT
                    rec.*,
                    v.plate_number,
                    r.route_name,
                    c.username AS conductor_username,
                    u.username AS reconciled_by_username
                FROM reconciliations rec
                LEFT JOIN vehicles v ON v.id = rec.vehicle_id
                LEFT JOIN routes r ON r.id = rec.route_id
                LEFT JOIN users c ON c.id = rec.conductor_user_id
                LEFT JOIN users u ON u.id = rec.reconciled_by_user_id
                WHERE rec.id = ?
            `).get(Number(result.lastInsertRowid));

            return res.status(201).json({
                status: "success",
                message: `Reconciliation saved (${reconStatus}).`,
                reconciliation: saved
            });
        } catch (error) {
            console.error("Reconciliation creation failed:", error);
            return res.status(500).json({
                status: "error",
                message: "Could not save reconciliation."
            });
        }
    }
);

app.get(
    "/api/reconciliations",
    authenticateToken,
    authorizeRoles("admin", "sacco_manager", "conductor"),
    (req, res) => {
        try {
            const rows = db.prepare(`
                SELECT
                    rec.*,
                    v.plate_number,
                    r.route_name,
                    c.username AS conductor_username,
                    u.username AS reconciled_by_username
                FROM reconciliations rec
                LEFT JOIN vehicles v ON v.id = rec.vehicle_id
                LEFT JOIN routes r ON r.id = rec.route_id
                LEFT JOIN users c ON c.id = rec.conductor_user_id
                LEFT JOIN users u ON u.id = rec.reconciled_by_user_id
                ORDER BY rec.reconciliation_date DESC, rec.id DESC
                LIMIT 100
            `).all();

            return res.json({
                status: "success",
                count: rows.length,
                reconciliations: rows
            });
        } catch (error) {
            console.error("Reconciliation list failed:", error);
            return res.status(500).json({
                status: "error",
                message: "Could not retrieve reconciliations."
            });
        }
    }
);


// REVENUE & PROFIT/LOSS (P&L) ANALYTICS + FINANCIAL REPORTS


function buildFinancialReportData({ startDate, endDate, routeId, vehicleId }) {
    const txConds = [];
    const txParams = [];
    if (isValidDateString(startDate)) {
        txConds.push("substr(t.dateTime, 1, 10) >= ?");
        txParams.push(startDate.trim());
    }
    if (isValidDateString(endDate)) {
        txConds.push("substr(t.dateTime, 1, 10) <= ?");
        txParams.push(endDate.trim());
    }
    if (validPositiveId(routeId)) {
        txConds.push("t.route_id = ?");
        txParams.push(Number(routeId));
    }
    if (validPositiveId(vehicleId)) {
        txConds.push("t.vehicle_id = ?");
        txParams.push(Number(vehicleId));
    }
    const txWhere = txConds.length ? `WHERE ${txConds.join(" AND ")}` : "";

    const expConds = [];
    const expParams = [];
    if (isValidDateString(startDate)) {
        expConds.push("substr(e.expense_date, 1, 10) >= ?");
        expParams.push(startDate.trim());
    }
    if (isValidDateString(endDate)) {
        expConds.push("substr(e.expense_date, 1, 10) <= ?");
        expParams.push(endDate.trim());
    }
    if (validPositiveId(routeId)) {
        expConds.push("e.route_id = ?");
        expParams.push(Number(routeId));
    }
    if (validPositiveId(vehicleId)) {
        expConds.push("e.vehicle_id = ?");
        expParams.push(Number(vehicleId));
    }
    const expWhere = expConds.length ? `WHERE ${expConds.join(" AND ")}` : "";

    const revTotals = db.prepare(`
        SELECT
            COUNT(*) AS transaction_count,
            COALESCE(SUM(t.passengers), 0) AS total_passengers,
            COALESCE(SUM(COALESCE(t.expected_total, t.fare * t.passengers)), 0) AS expected_revenue,
            COALESCE(SUM(COALESCE(t.amount_received, t.total)), 0) AS gross_revenue,
            COALESCE(SUM(CASE WHEN LOWER(t.paymentmethod) LIKE '%mpesa%' OR LOWER(t.paymentmethod) LIKE '%m-pesa%' THEN COALESCE(t.amount_received, t.total) ELSE 0 END), 0) AS mpesa_revenue,
            COALESCE(SUM(CASE WHEN LOWER(t.paymentmethod) LIKE '%cash%' THEN COALESCE(t.amount_received, t.total) ELSE 0 END), 0) AS cash_revenue
        FROM transactions t
        ${txWhere}
    `).get(...txParams);

    const expTotals = db.prepare(`
        SELECT
            COUNT(*) AS expense_count,
            COALESCE(SUM(e.amount), 0) AS total_expenses
        FROM expenses e
        ${expWhere}
    `).get(...expParams);

    const grossRevenue = roundMoney(revTotals.gross_revenue || 0);
    const expectedRevenue = roundMoney(revTotals.expected_revenue || 0);
    const totalExpenses = roundMoney(expTotals.total_expenses || 0);
    const netProfit = roundMoney(grossRevenue - totalExpenses);
    const collectionEfficiencyPct = expectedRevenue > 0
        ? roundMoney(Math.min(100, (grossRevenue / expectedRevenue) * 100))
        : 100;
    const profitMarginPct = grossRevenue > 0
        ? roundMoney((netProfit / grossRevenue) * 100)
        : 0;

    const byVehicle = db.prepare(`
        SELECT
            v.id AS vehicle_id,
            v.plate_number,
            v.fleet_code,
            v.status AS vehicle_status,
            r.route_name AS assigned_route_name,
            COALESCE((
                SELECT SUM(COALESCE(t.amount_received, t.total))
                FROM transactions t
                WHERE t.vehicle_id = v.id
                  ${isValidDateString(startDate) ? "AND substr(t.dateTime, 1, 10) >= ?" : ""}
                  ${isValidDateString(endDate) ? "AND substr(t.dateTime, 1, 10) <= ?" : ""}
            ), 0) AS revenue,
            COALESCE((
                SELECT SUM(e.amount)
                FROM expenses e
                WHERE e.vehicle_id = v.id
                  ${isValidDateString(startDate) ? "AND substr(e.expense_date, 1, 10) >= ?" : ""}
                  ${isValidDateString(endDate) ? "AND substr(e.expense_date, 1, 10) <= ?" : ""}
            ), 0) AS expenses
        FROM vehicles v
        LEFT JOIN routes r ON r.id = v.assigned_route_id
        ${validPositiveId(vehicleId) ? "WHERE v.id = ?" : ""}
        ORDER BY v.plate_number ASC
    `).all(
        ...[
            ...(isValidDateString(startDate) ? [startDate.trim()] : []),
            ...(isValidDateString(endDate) ? [endDate.trim()] : []),
            ...(isValidDateString(startDate) ? [startDate.trim()] : []),
            ...(isValidDateString(endDate) ? [endDate.trim()] : []),
            ...(validPositiveId(vehicleId) ? [Number(vehicleId)] : [])
        ]
    ).map(row => {
        const rev = roundMoney(row.revenue || 0);
        const exp = roundMoney(row.expenses || 0);
        return {
            ...row,
            revenue: rev,
            expenses: exp,
            net_profit: roundMoney(rev - exp)
        };
    });

    const byRoute = db.prepare(`
        SELECT
            r.id AS route_id,
            r.route_code,
            r.route_name,
            COALESCE((
                SELECT SUM(COALESCE(t.amount_received, t.total))
                FROM transactions t
                WHERE t.route_id = r.id
                  ${isValidDateString(startDate) ? "AND substr(t.dateTime, 1, 10) >= ?" : ""}
                  ${isValidDateString(endDate) ? "AND substr(t.dateTime, 1, 10) <= ?" : ""}
            ), 0) AS revenue,
            COALESCE((
                SELECT SUM(e.amount)
                FROM expenses e
                WHERE e.route_id = r.id
                  ${isValidDateString(startDate) ? "AND substr(e.expense_date, 1, 10) >= ?" : ""}
                  ${isValidDateString(endDate) ? "AND substr(e.expense_date, 1, 10) <= ?" : ""}
            ), 0) AS expenses
        FROM routes r
        ${validPositiveId(routeId) ? "WHERE r.id = ?" : ""}
        ORDER BY r.route_name ASC
    `).all(
        ...[
            ...(isValidDateString(startDate) ? [startDate.trim()] : []),
            ...(isValidDateString(endDate) ? [endDate.trim()] : []),
            ...(isValidDateString(startDate) ? [startDate.trim()] : []),
            ...(isValidDateString(endDate) ? [endDate.trim()] : []),
            ...(validPositiveId(routeId) ? [Number(routeId)] : [])
        ]
    ).map(row => {
        const rev = roundMoney(row.revenue || 0);
        const exp = roundMoney(row.expenses || 0);
        return {
            ...row,
            revenue: rev,
            expenses: exp,
            net_profit: roundMoney(rev - exp)
        };
    });

    const expensesByCategory = db.prepare(`
        SELECT
            e.category,
            COUNT(*) AS count,
            COALESCE(SUM(e.amount), 0) AS total
        FROM expenses e
        ${expWhere}
        GROUP BY e.category
        ORDER BY total DESC
    `).all(...expParams).map(row => ({
        ...row,
        total: roundMoney(row.total || 0)
    }));

    return {
        filters: {
            start_date: isValidDateString(startDate) ? startDate.trim() : null,
            end_date: isValidDateString(endDate) ? endDate.trim() : null,
            route_id: validPositiveId(routeId) ? Number(routeId) : null,
            vehicle_id: validPositiveId(vehicleId) ? Number(vehicleId) : null
        },
        kpis: {
            transaction_count: Number(revTotals.transaction_count || 0),
            total_passengers: Number(revTotals.total_passengers || 0),
            expected_revenue: expectedRevenue,
            gross_revenue: grossRevenue,
            mpesa_revenue: roundMoney(revTotals.mpesa_revenue || 0),
            cash_revenue: roundMoney(revTotals.cash_revenue || 0),
            collection_efficiency_pct: collectionEfficiencyPct,
            expense_count: Number(expTotals.expense_count || 0),
            total_expenses: totalExpenses,
            net_profit: netProfit,
            profit_margin_pct: profitMarginPct
        },
        by_vehicle: byVehicle,
        by_route: byRoute,
        expenses_by_category: expensesByCategory
    };
}

app.get(
    "/api/analytics/financial-summary",
    authenticateToken,
    authorizeRoles("admin", "sacco_manager", "conductor"),
    (req, res) => {
        try {
            const report = buildFinancialReportData({
                startDate: req.query.start_date,
                endDate: req.query.end_date,
                routeId: req.query.route_id,
                vehicleId: req.query.vehicle_id
            });
            return res.json({
                status: "success",
                ...report
            });
        } catch (error) {
            console.error("Financial analytics failed:", error);
            return res.status(500).json({
                status: "error",
                message: "Could not generate financial analytics."
            });
        }
    }
);

app.get(
    "/api/reports/financial",
    authenticateToken,
    authorizeRoles("admin", "sacco_manager"),
    (req, res) => {
        try {
            const report = buildFinancialReportData({
                startDate: req.query.start_date,
                endDate: req.query.end_date,
                routeId: req.query.route_id,
                vehicleId: req.query.vehicle_id
            });
            return res.json({
                status: "success",
                generated_at: new Date().toISOString(),
                report
            });
        } catch (error) {
            console.error("Financial report generation failed:", error);
            return res.status(500).json({
                status: "error",
                message: "Could not generate financial report."
            });
        }
    }
);

app.get(
    "/api/reports/financial/download",
    authenticateToken,
    authorizeRoles("admin", "sacco_manager"),
    (req, res) => {
        try {
            const report = buildFinancialReportData({
                startDate: req.query.start_date,
                endDate: req.query.end_date,
                routeId: req.query.route_id,
                vehicleId: req.query.vehicle_id
            });

            const lines = [];
            lines.push(["Section", "Metric / Entity", "Gross / Expected (KSh)", "Expenses / Cash (KSh)", "Net / Variance (KSh)"].map(escapeCsvField).join(","));
            lines.push(["Profit & Loss Summary", "Gross Collected Revenue", report.kpis.gross_revenue.toFixed(2), report.kpis.total_expenses.toFixed(2), report.kpis.net_profit.toFixed(2)].map(escapeCsvField).join(","));
            lines.push(["Payment Breakdown", "M-Pesa vs Cash Revenue", report.kpis.mpesa_revenue.toFixed(2), report.kpis.cash_revenue.toFixed(2), report.kpis.collection_efficiency_pct.toFixed(2)].map(escapeCsvField).join(","));

            for (const v of report.by_vehicle) {
                lines.push(["Fleet P&L", `${v.plate_number} (${v.assigned_route_name || "Unassigned"})`, v.revenue.toFixed(2), v.expenses.toFixed(2), v.net_profit.toFixed(2)].map(escapeCsvField).join(","));
            }

            for (const r of report.by_route) {
                lines.push(["Route P&L", `${r.route_code} - ${r.route_name}`, r.revenue.toFixed(2), r.expenses.toFixed(2), r.net_profit.toFixed(2)].map(escapeCsvField).join(","));
            }

            for (const c of report.expenses_by_category) {
                lines.push(["Expense Category", c.category, c.total.toFixed(2), "", ""].map(escapeCsvField).join(","));
            }

            const stamp = new Date().toISOString().slice(0, 10);
            res.setHeader("Content-Type", "text/csv; charset=utf-8");
            res.setHeader("Content-Disposition", `attachment; filename="smart-matatu-financial-report-${stamp}.csv"`);
            return res.send(lines.join("\n"));
        } catch (error) {
            console.error("CSV report download failed:", error);
            return res.status(500).json({
                status: "error",
                message: "Could not download financial report."
            });
        }
    }
);


// DARAJA M-PESA STK PUSH, CALLBACK & STATUS


async function getDarajaAccessToken() {
    const key = process.env.MPESA_CONSUMER_KEY;
    const secret = process.env.MPESA_CONSUMER_SECRET;
    if (!key || !secret) {
        return null;
    }

    const baseUrl =
        process.env.MPESA_ENV === "production"
            ? "https://api.safaricom.co.ke"
            : "https://sandbox.safaricom.co.ke";

    const credentials = Buffer.from(`${key}:${secret}`).toString("base64");
    const response = await fetch(
        `${baseUrl}/oauth/v1/generate?grant_type=client_credentials`,
        {
            headers: {
                Authorization: `Basic ${credentials}`
            }
        }
    );

    if (!response.ok) {
        throw new Error(`Daraja OAuth failed with HTTP ${response.status}`);
    }

    const data = await response.json();
    return { token: data.access_token, baseUrl };
}

app.post(
    "/api/payments/mpesa/stk-push",
    authenticateToken,
    authorizeRoles("conductor", "sacco_manager", "admin"),
    async (req, res) => {
        const {
            phone_number,
            amount,
            passengers = 1,
            fare_per_passenger,
            route_id,
            vehicle_id,
            boarding_stage_id,
            alighting_stage_id,
            trip_id,
            transaction_id
        } = req.body || {};

        const normalizedPhone = normalizePhoneNumber(phone_number);
        const numericAmount = Number(amount);

        if (!normalizedPhone) {
            return res.status(400).json({
                status: "error",
                message: "Enter a valid Kenyan M-Pesa phone number (e.g., 0712345678 or 254712345678)."
            });
        }

        if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
            return res.status(400).json({
                status: "error",
                message: "Amount to pay via M-Pesa must be greater than 0."
            });
        }

        const cleanAmount = roundMoney(numericAmount);
        const cleanPassengers = Math.max(1, Number.parseInt(passengers, 10) || 1);
        const cleanFarePerPassenger =
            fare_per_passenger !== undefined && Number(fare_per_passenger) > 0
                ? roundMoney(Number(fare_per_passenger))
                : roundMoney(cleanAmount / cleanPassengers);

        const checkoutRequestId = `ws_CO_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
        const merchantRequestId = `MR_${Date.now()}_${Math.floor(1000 + Math.random() * 9000)}`;
        const accountReference = transaction_id || `MT-${Date.now()}`;

        const shortcode = process.env.MPESA_SHORTCODE;
        const passkey = process.env.MPESA_PASSKEY;
        const callbackUrl = process.env.MPESA_CALLBACK_URL;

        try {
            let mpesaResponse = {
                MerchantRequestID: merchantRequestId,
                CheckoutRequestID: checkoutRequestId,
                ResponseCode: "0",
                ResponseDescription: "STK push simulated in sandbox mode.",
                CustomerMessage: "Success. Request accepted for processing"
            };

            let autoStatus = "pending";
            let receiptNumber = null;

            const auth = await getDarajaAccessToken();
            if (auth && shortcode && passkey && callbackUrl) {
                const timestamp = new Date()
                    .toISOString()
                    .replace(/[-:TZ.]/g, "")
                    .slice(0, 14);
                const password = Buffer.from(
                    `${shortcode}${passkey}${timestamp}`
                ).toString("base64");

                const stkRes = await fetch(
                    `${auth.baseUrl}/mpesa/stkpush/v1/processrequest`,
                    {
                        method: "POST",
                        headers: {
                            Authorization: `Bearer ${auth.token}`,
                            "Content-Type": "application/json"
                        },
                        body: JSON.stringify({
                            BusinessShortCode: shortcode,
                            Password: password,
                            Timestamp: timestamp,
                            TransactionType: "CustomerPayBillOnline",
                            Amount: Math.max(1, Math.round(cleanAmount)),
                            PartyA: normalizedPhone,
                            PartyB: shortcode,
                            PhoneNumber: normalizedPhone,
                            CallBackURL: callbackUrl,
                            AccountReference: accountReference,
                            TransactionDesc: "Smart Matatu Fare"
                        })
                    }
                );

                const stkData = await stkRes.json();
                console.log("DARAJA STK RESPONSE:", stkData);
                if (!stkRes.ok || stkData.errorCode) {
                    return res.status(400).json({
                        status: "error",
                        message: stkData.errorMessage || stkData.ResponseDescription || "M-Pesa STK push failed."
                    });
                }

                mpesaResponse = stkData;
            } else {
                console.log("DARAJA STK MODE: Simulation fallback (check MPESA_* env vars).");
                autoStatus = "completed";
                receiptNumber = `SIM${Date.now().toString().slice(-8)}`;
            }

            db.prepare(`
                INSERT INTO mpesa_payments (
                    merchant_request_id,
                    checkout_request_id,
                    phone_number,
                    amount,
                    account_reference,
                    transaction_desc,
                    trip_id,
                    route_id,
                    vehicle_id,
                    boarding_stage_id,
                    alighting_stage_id,
                    passengers,
                    required_fare_per_passenger,
                    status,
                    mpesa_receipt_number,
                    result_code,
                    result_desc,
                    created_by_user_id
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
                mpesaResponse.MerchantRequestID || merchantRequestId,
                mpesaResponse.CheckoutRequestID || checkoutRequestId,
                normalizedPhone,
                cleanAmount,
                accountReference,
                "Smart Matatu Fare",
                validPositiveId(trip_id) ? Number(trip_id) : null,
                validPositiveId(route_id) ? Number(route_id) : null,
                validPositiveId(vehicle_id) ? Number(vehicle_id) : null,
                validPositiveId(boarding_stage_id) ? Number(boarding_stage_id) : null,
                validPositiveId(alighting_stage_id) ? Number(alighting_stage_id) : null,
                cleanPassengers,
                cleanFarePerPassenger,
                autoStatus,
                receiptNumber,
                autoStatus === "completed" ? "0" : null,
                autoStatus === "completed" ? "Simulated M-Pesa payment confirmed." : "Awaiting customer PIN.",
                req.user.id
            );

            return res.status(201).json({
                status: "success",
                message:
                    autoStatus === "completed"
                        ? `M-Pesa payment of KSh ${cleanAmount.toFixed(2)} confirmed (${receiptNumber}).`
                        : `STK Push sent to ${normalizedPhone}. Prompt customer to enter M-Pesa PIN.`,
                payment: {
                    checkout_request_id: mpesaResponse.CheckoutRequestID || checkoutRequestId,
                    phone_number: normalizedPhone,
                    amount: cleanAmount,
                    status: autoStatus,
                    mpesa_receipt_number: receiptNumber
                }
            });
        } catch (error) {
            console.error("M-Pesa STK push error:", error);
            return res.status(500).json({
                status: "error",
                message: "Could not initiate M-Pesa payment."
            });
        }
    }
);

app.post("/api/payments/mpesa/callback", (req, res) => {
    try {
        const stkCallback = req.body?.Body?.stkCallback;
        if (!stkCallback || !stkCallback.CheckoutRequestID) {
            return res.json({ ResultCode: 0, ResultDesc: "Accepted" });
        }

        const checkoutId = stkCallback.CheckoutRequestID;
        const resultCode = String(stkCallback.ResultCode);
        const resultDesc = String(stkCallback.ResultDesc || "");

        const payment = db.prepare(`
            SELECT * FROM mpesa_payments WHERE checkout_request_id = ?
        `).get(checkoutId);

        if (!payment) {
            return res.json({ ResultCode: 0, ResultDesc: "Accepted" });
        }

        if (resultCode === "0") {
            const items = stkCallback.CallbackMetadata?.Item || [];
            const receiptItem = items.find(i => i.Name === "MpesaReceiptNumber");
            const amountItem = items.find(i => i.Name === "Amount");
            const paidAmount = amountItem && Number.isFinite(Number(amountItem.Value))
                ? roundMoney(Number(amountItem.Value))
                : payment.amount;
            const receiptCode = receiptItem?.Value || `MPESA-${Date.now()}`;

            db.prepare(`
                UPDATE mpesa_payments
                SET status = 'completed',
                    amount = ?,
                    mpesa_receipt_number = ?,
                    result_code = ?,
                    result_desc = ?,
                    updated_at = CURRENT_TIMESTAMP
                WHERE checkout_request_id = ?
            `).run(paidAmount, receiptCode, resultCode, resultDesc, checkoutId);
        } else {
            db.prepare(`
                UPDATE mpesa_payments
                SET status = 'failed',
                    result_code = ?,
                    result_desc = ?,
                    updated_at = CURRENT_TIMESTAMP
                WHERE checkout_request_id = ?
            `).run(resultCode, resultDesc, checkoutId);
        }

        return res.json({ ResultCode: 0, ResultDesc: "Callback processed" });
    } catch (error) {
        console.error("M-Pesa callback error:", error);
        return res.json({ ResultCode: 0, ResultDesc: "Received" });
    }
});

app.get(
    "/api/payments/mpesa/:checkoutRequestId/status",
    authenticateToken,
    (req, res) => {
        const payment = db.prepare(`
            SELECT * FROM mpesa_payments WHERE checkout_request_id = ?
        `).get(req.params.checkoutRequestId);

        if (!payment) {
            return res.status(404).json({
                status: "error",
                message: "M-Pesa payment request not found."
            });
        }

        return res.json({
            status: "success",
            payment
        });
    }
);


const server = app.listen(PORT, () => {
    console.log("-----------------------------------");
    console.log("SMART MATATU BACKEND STARTED");
    console.log("-----------------------------------");
    console.log(`Backend: http://localhost:${PORT}`);
    console.log(`SQLite: ${databasePath}`);
    console.log("Nyeri -> Chaka Route, Fleet & Stages: Ready");
    console.log("Fleet, Expenses, Reconciliation, Analytics & Reports: Enabled");
    console.log(
        hasLiveDarajaConfig
            ? "M-Pesa STK Integration: Live Daraja Configured"
            : "M-Pesa STK Integration: Simulation Fallback (Missing MPESA_* env vars)"
    );
    console.log("-----------------------------------");
});


function shutdown() {
    server.close(() => {
        db.close();
        console.log("Server and SQLite database closed.");
        process.exit(0);
    });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

