/* Record each new note in an audit table; the trigger body holds semicolons. */
CREATE TABLE audit (note_id INTEGER NOT NULL, kind TEXT NOT NULL);

CREATE TRIGGER notes_audit AFTER INSERT ON notes
BEGIN
  INSERT INTO audit (note_id, kind) VALUES (NEW.id, CASE WHEN NEW.body = '' THEN 'empty' ELSE 'text' END);
  INSERT INTO audit (note_id, kind) VALUES (NEW.id, 'inserted');
END;
