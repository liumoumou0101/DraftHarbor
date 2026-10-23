const fs = require("fs/promises");
const path = require("path");
const { writeJsonAtomic } = require("./atomic-write");
function validId(value) {
  if (
    typeof value !== "string" ||
    !value ||
    value.length > 160 ||
    !/^[a-zA-Z0-9_-]+$/.test(value) ||
    /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(value)
  )
    throw new Error("无效标识");
  return value;
}
function dir(projectPath) {
  return path.join(projectPath, "story-sessions");
}
async function read(projectPath, id) {
  try {
    return JSON.parse(
      await fs.readFile(
        path.join(dir(projectPath), validId(id) + ".json"),
        "utf8",
      ),
    );
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
}
async function write(projectPath, session) {
  await writeJsonAtomic(
    path.join(dir(projectPath), validId(session.id) + ".json"),
    session,
  );
  return session;
}
async function list(projectPath) {
  let names;
  try {
    names = await fs.readdir(dir(projectPath));
  } catch (e) {
    if (e.code === "ENOENT") return [];
    throw e;
  }
  return Promise.all(
    names
      .filter((x) => /^[\w-]+\.json$/.test(x))
      .map((x) => read(projectPath, x.slice(0, -5))),
  );
}
module.exports = { validId, read, write, list };
