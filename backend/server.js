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

const frontendDir = path.join(__dirname, "..", "frontend");
const pagesDir = path.join(frontendDir, "pages");

app.use(cors());
app.use(express.json());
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
        status TEXT NOT NULL DEFAULT 'active',
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
`);

addColumnIfMissing("users", "email", "TEXT");
addColumnIfMissing("users", "status", "TEXT NOT NULL DEFAULT 'active'");
addColumnIfMissing("users", "sacco_id", "INTEGER");

const findUserByUsername = db.prepare(`
    SELECT id, username, password_hash, email, role, status, sacco_id, created_at
    FROM users
    WHERE username = ?
`);

const findUserById = db.prepare(`
    SELECT id, username, password_hash, email, role, status, sacco_id, created_at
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
    SELECT id, username, email, role, status, sacco_id, created_at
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
        FOREIGN KEY (created_by_user_id) REFERENCES users(id)
    )
`);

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

    CREATE INDEX IF NOT EXISTS idx_trips_creator
        ON trips(created_by_user_id);

    CREATE INDEX IF NOT EXISTS idx_trips_conductor
        ON trips(assigned_conductor_user_id);

    CREATE INDEX IF NOT EXISTS idx_transactions_trip
        ON transactions(trip_id);
`);

console.log("Trip management database initialized.");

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
        FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_mpesa_checkout_id
        ON mpesa_payments(checkout_request_id);
`);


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

console.log("SACCO and routes tables initialized.");


// INITIAL SACCO, ROUTE & STAGES (NYERI TO CHAKA)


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

console.log("Nyekicha SACCO pilot & Nyeri-Chaka stages initialized.");

console.log(
    "REGISTERED SACCOS:",
    db.prepare("SELECT COUNT(*) AS count FROM saccos").get().count
);

console.log(
    "REGISTERED ROUTES:",
    db.prepare("SELECT COUNT(*) AS count FROM routes").get().count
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


// TRIP MANAGEMENT (VARIABLE / CONDITION-BASED FARES)


app.post(
    "/api/trips",
    authenticateToken,
    authorizeRoles("conductor", "sacco_manager", "admin"),
    (req, res) => {
        const {
            route_id,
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
                    created_by_user_id,
                    assigned_conductor_user_id,
                    required_fare,
                    fare_condition,
                    fare_notes,
                    status
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, 'active')
            `).run(
                tripCode,
                route.id,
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
                    u.username AS conductor_username
                FROM trips t
                INNER JOIN routes r ON r.id = t.route_id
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
                u.username AS conductor_username
            FROM trips t
            INNER JOIN routes r ON r.id = t.route_id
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
                    u.username AS conductor_username
                FROM trips t
                INNER JOIN routes r ON r.id = t.route_id
                INNER JOIN saccos s ON s.id = r.sacco_id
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
                    saccos.sacco_code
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
        expected_total,
        amount_received,
        mpesa_receipt_number,
        phone_number
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

const getAllTransactions = db.prepare(`
    SELECT
        id,
        fare,
        passengers,
        total,
        paymentmethod,
        status,
        dateTime,
        route,
        route_id,
        boarding_stage_id,
        alighting_stage_id,
        created_by_user_id,
        trip_id,
        expected_total,
        amount_received,
        mpesa_receipt_number,
        phone_number
    FROM transactions
    ORDER BY rowid ASC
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
                if (!stkRes.ok || stkData.errorCode) {
                    return res.status(400).json({
                        status: "error",
                        message: stkData.errorMessage || stkData.ResponseDescription || "M-Pesa STK push failed."
                    });
                }

                mpesaResponse = stkData;
            } else {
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
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
                mpesaResponse.MerchantRequestID || merchantRequestId,
                mpesaResponse.CheckoutRequestID || checkoutRequestId,
                normalizedPhone,
                cleanAmount,
                accountReference,
                "Smart Matatu Fare",
                validPositiveId(trip_id) ? Number(trip_id) : null,
                validPositiveId(route_id) ? Number(route_id) : null,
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
    console.log("Nyeri -> Chaka Route & Stages: Ready");
    console.log("Variable Trip Fares & Underpayment Alerts: Enabled");
    console.log("M-Pesa STK Integration: Enabled");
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