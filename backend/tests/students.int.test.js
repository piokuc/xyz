process.env.NODE_ENV = process.env.NODE_ENV || "test";
const request = require("supertest");
const { app } = require("../src/app");
const { db } = require("../src/config");
const fs = require("fs");
const path = require("path");

// Helpers to run SQL files for test DB setup
const runSqlFile = async (filePath) => {
  const sql = fs.readFileSync(filePath, "utf8");
  // split by ; but keep function bodies intact by using simple approach: rely on psql-compatible files
  // Here we just run whole file via single query since pg supports multiple statements
  await db.query(sql);
};

// Login helper to get cookies and csrf token
const loginAndGetAuth = async () => {
  const res = await request(app)
    .post("/api/v1/auth/login")
    .send({ username: "admin@school-admin.com", password: "3OU4zn3q6Zh9" });
  const setCookies = res.headers["set-cookie"] || [];
  const access = setCookies.find((c) => c.startsWith("accessToken="));
  const refresh = setCookies.find((c) => c.startsWith("refreshToken="));
  const csrf = setCookies.find((c) => c.startsWith("csrfToken="));
  if (!access || !refresh || !csrf) {
    // Aid debugging in CI/local by exposing headers when login fails
    // Note: This throws to fail fast
    // eslint-disable-next-line no-console
    console.error("Login headers:", res.headers);
    // eslint-disable-next-line no-console
    console.error("Login body:", res.body);
    throw new Error("Failed to obtain auth cookies; ensure seed data and env are set");
  }
  const pick = (cookieStr) => cookieStr.split(";")[0];
  const cookie = [pick(access), pick(refresh), pick(csrf)].join("; ");
  const csrfToken = decodeURIComponent(pick(csrf).split("=")[1]);
  return { cookie, csrfToken };
};

jest.setTimeout(20000);

beforeAll(async () => {
  // Ensure test DB is clean and seeded
  const tablesPath = path.resolve(__dirname, "../../seed_db/tables.sql");
  const seedPath = path.resolve(__dirname, "../../seed_db/seed-db.sql");
  // Hard reset schema to make test runs idempotent
  await db.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  await runSqlFile(tablesPath);
  await runSqlFile(seedPath);
});

afterAll(async () => {
  await db.end();
});

describe("Students API", () => {
  it("GET /students should list students or 404 when none", async () => {
    const { cookie, csrfToken } = await loginAndGetAuth();
    const res = await request(app)
      .get("/api/v1/students")
      .set("Cookie", cookie)
      .set("x-csrf-token", csrfToken);

    // Depending on seed, there may be 0 students; service throws 404 in that case
    if (res.status === 200) {
      expect(Array.isArray(res.body.students)).toBe(true);
    } else {
      expect(res.status).toBe(404);
    }
  });

  it("POST /students should add a student and send email (may be stubbed)", async () => {
    const { cookie, csrfToken } = await loginAndGetAuth();
    const payload = {
      name: "Test Student",
      email: `student_${Date.now()}@example.com`,
      gender: "Male",
      phone: "1234567890",
      class: "Class 1",
      section: "A",
      roll: 11,
      admissionDate: "2024-01-01",
      systemAccess: false,
    };
    const res = await request(app)
      .post("/api/v1/students")
      .set("Cookie", cookie)
      .set("x-csrf-token", csrfToken)
      .send(payload)
      .expect(200);

    expect(res.body).toHaveProperty("message");
  });

  it("GET /students/:id should return student detail", async () => {
    const { cookie, csrfToken } = await loginAndGetAuth();
    // Create one first
    const create = await request(app)
      .post("/api/v1/students")
      .set("Cookie", cookie)
      .set("x-csrf-token", csrfToken)
      .send({
        name: "Detail Student",
        email: `detail_${Date.now()}@example.com`,
        class: "Class 1",
        section: "A",
        roll: Math.floor(Math.random() * 1000),
      })
      .expect(200);

    // There is no id returned in service response; fetch list to find it
    const list = await request(app)
      .get("/api/v1/students")
      .set("Cookie", cookie)
      .set("x-csrf-token", csrfToken);

    if (list.status === 404) return; // no students scenario
    const anyId = list.body.students[0].id;
    const res = await request(app)
      .get(`/api/v1/students/${anyId}`)
      .set("Cookie", cookie)
      .set("x-csrf-token", csrfToken)
      .expect(200);
    expect(res.body).toHaveProperty("id");
  });

  it("PUT /students/:id should update student", async () => {
    const { cookie, csrfToken } = await loginAndGetAuth();
    // get an id (or create if none)
    let list = await request(app)
      .get("/api/v1/students")
      .set("Cookie", cookie)
      .set("x-csrf-token", csrfToken);

    if (list.status === 404) {
      await request(app)
        .post("/api/v1/students")
        .set("Cookie", cookie)
        .set("x-csrf-token", csrfToken)
        .send({
          name: "Updatable Student",
          email: `upd_${Date.now()}@example.com`,
          class: "Class 1",
          section: "A",
        })
        .expect(200);
      list = await request(app)
        .get("/api/v1/students")
        .set("Cookie", cookie)
        .set("x-csrf-token", csrfToken);
    }

    const id = list.body.students[0].id;
    const res = await request(app)
      .put(`/api/v1/students/${id}`)
      .set("Cookie", cookie)
      .set("x-csrf-token", csrfToken)
      .send({ name: "Updated Name", email: `upd_${Date.now()}@example.com` })
      .expect(200);
    expect(res.body).toHaveProperty("message");
  });

  it("POST /students/:id/status should change status", async () => {
    const { cookie, csrfToken } = await loginAndGetAuth();
    let list = await request(app)
      .get("/api/v1/students")
      .set("Cookie", cookie)
      .set("x-csrf-token", csrfToken);
    if (list.status === 404) {
      await request(app)
        .post("/api/v1/students")
        .set("Cookie", cookie)
        .set("x-csrf-token", csrfToken)
        .send({
          name: "Status Student",
          email: `status_${Date.now()}@example.com`,
          class: "Class 1",
          section: "A",
        })
        .expect(200);
      list = await request(app)
        .get("/api/v1/students")
        .set("Cookie", cookie)
        .set("x-csrf-token", csrfToken);
    }
    const id = list.body.students[0].id;
    const res = await request(app)
      .post(`/api/v1/students/${id}/status`)
      .set("Cookie", cookie)
      .set("x-csrf-token", csrfToken)
      .send({ status: false })
      .expect(200);
    expect(res.body).toHaveProperty("message");
  });
});


