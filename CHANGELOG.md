# Changelog

## 0.1.0

First version, for SuperOffice CRM Online's REST API (`/api/v1`), with the shared baseline of the server template
(gateway, key admission, redaction, audit, changes in batch, business function labels).

- Reads: the signed-in user, companies, persons, sales (with history), follow-ups (appointments and tasks), requests
  (tickets) with their messages, projects, users and list values; a company overview in one call; the open pipeline
  summed by stage and owner. Companies, persons, the signed-in user and the pipeline answer in a fixed form.
- Changes: create and change companies, persons, follow-ups, sales, projects and requests; move a person to another
  company; mark a sale sold, lost or stalled with the reason; add an internal note or a reply to a request (sent only to the request's
  own customer address, read from SuperOffice); delete a planned follow-up
  that is not done, does not repeat and has no other participants. Batches of up to 200 for new companies, new
  follow-ups and changed sales.
- The client sends only the writes on a fixed list (`ALLOWED_WRITES`): nothing reaches users, roles, lists, field
  layouts or merges, and no company, person, sale, project or request is deleted.
