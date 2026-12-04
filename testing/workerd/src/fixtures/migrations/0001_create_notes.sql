-- Notes, and a note whose text holds a semicolon; it must not split the statement.
CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL);
INSERT INTO notes (body) VALUES ('first; seeded');
