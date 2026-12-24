import { Router } from "express";
import { getDb } from "../db/connection.js";
import { ObjectId } from "mongodb";
import { attachAuth, requireAuth } from "../db/auth.js";

const router = Router();

// Every request gets `req.auth` (the verified Better Auth session user, or
// null) attached — handlers use it to identify the caller server-side.
router.use(attachAuth);

const JOINERS_COLLECTION = "event_joiners";

/**
 * Shared validation for create/update payloads. Returns either a sanitized
 * event object or { error } with an HTTP status + message. The organizer
 * identity is NEVER taken from the body — callers pass it in after
 * verification (see createEvent/updateEvent below).
 */
function validateEventInput(body) {
  const title = typeof body.title === "string" ? body.title.trim() : "";
  const eventType = typeof body.eventType === "string" ? body.eventType.trim() : "";
  const location = typeof body.location === "string" ? body.location.trim() : "";
  const description = typeof body.description === "string" ? body.description.trim() : "";
  const imageUrl = typeof body.imageUrl === "string" ? body.imageUrl.trim() : "";

  if (!title) return { error: { status: 400, message: "Event title is required." } };
  if (!eventType) return { error: { status: 400, message: "Event type is required." } };
  if (!location) return { error: { status: 400, message: "Location is required." } };

  // eventDate: must parse as a date and not be in the past (today counts).
  const date = new Date(body.eventDate);
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    return { error: { status: 400, message: "Event date must be a valid date." } };
  }
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  if (date < startOfToday) {
    return {
      error: { status: 400, message: "Event date must be today or a future date." },
    };
  }

  return {
    event: {
      title,
      description: description || null,
      eventType,
      imageUrl: imageUrl || null,
      location,
      // Stored as an ISO string, matching the existing documents' format.
      eventDate: date.toISOString(),
    },
  };
}

// GET /events/recent
// Returns at most 6 upcoming events (eventDate in the future),
// soonest first. Reuses the shared MongoDB connection from db/connection.js.
router.get("/recent", async (req, res, next) => {
    try {
        const now = new Date();

        // Only future events. eventDate may be stored either as a real BSON
        // date or as an ISO 8601 string. MongoDB never compares values across
        // BSON types (strings sort before dates in the type order), so a bare
        // `{ $gt: new Date() }` would silently match no string-typed dates.
        // Compare each stored type against a value of the same type instead:
        //   - date fields   vs. a Date
        //   - string fields vs. now.toISOString() (ISO 8601 strings sort
        //     lexicographically in the same chronological order as dates)
        const events = await getDb()
            .collection("events")
            .find({
                $or: [
                    { eventDate: { $type: "date", $gt: now } },
                    { eventDate: { $type: "string", $gt: now.toISOString() } },
                ],
            })
            .sort({ eventDate: 1 }) // soonest event first (ascending)
            .limit(6) // maximum 6 results
            .toArray();

        // events is a plain array - empty [] when nothing is upcoming.
        res.status(200).json({
            success: true,
            message: "Upcoming events retrieved successfully",
            data: events,
        });
    } catch (err) {
        // Hand the error to the centralized error handler in index.js.
        next(err);
    }
});


// GET /events/categories
// The distinct event types present in the real event data (sorted) — used by
// the create form and any category filter UI so the lists match actual data.
router.get("/categories", async (req, res, next) => {
  try {
    const categories = await getDb()
      .collection("events")
      .distinct("eventType");

    res.status(200).json({
      success: true,
      message: "Event categories retrieved successfully",
      data: categories
        .filter((type) => typeof type === "string" && type.trim())
        .map((type) => type.trim())
        .sort((a, b) => a.localeCompare(b)),
    });
  } catch (err) {
    next(err);
  }
});


// GET /events
// Returns all upcoming events, soonest first.
router.get("/", async (req, res, next) => {
  try {
    const now = new Date();

    const events = await getDb()
      .collection("events")
      .find({
        $or: [
          { eventDate: { $type: "date", $gt: now } },
          { eventDate: { $type: "string", $gt: now.toISOString() } },
        ],
      })
      .sort({ eventDate: 1 })
      .toArray();

    res.status(200).json({
      success: true,
      message: "Upcoming events retrieved successfully",
      data: events,
    });
  } catch (err) {
    next(err);
  }
});


// POST /events
// Creates an event. Requires a signed-in user; the organizer is attached
// server-side from the verified session — an organizerEmail/organizerName
// sent in the body is ignored, so identity cannot be spoofed by clients.
router.post("/", requireAuth, async (req, res, next) => {
  try {
    const { event, error } = validateEventInput(req.body ?? {});
    if (error) {
      return res.status(error.status).json({
        success: false,
        message: error.message,
      });
    }

    const now = new Date().toISOString();
    const doc = {
      ...event,
      organizerName: req.auth.name || null, // from the verified session
      organizerEmail: req.auth.email, // from the verified session
      createdAt: now,
      updatedAt: now,
    };

    const result = await getDb()
      .collection("events")
      .insertOne(doc);

    res.status(201).json({
      success: true,
      message: "Event created successfully",
      data: { ...doc, _id: result.insertedId },
    });
  } catch (err) {
    next(err);
  }
});


// GET /events/mine
// Events created by the signed-in user only (organizerEmail matches the
// verified session email), soonest first, each with its joiner count.
// Requires authentication.
router.get("/mine", requireAuth, async (req, res, next) => {
  try {
    const events = await getDb()
      .collection("events")
      .find({ organizerEmail: req.auth.email })
      .sort({ eventDate: 1 })
      .toArray();

    // Per-event volunteer counts for the organizer dashboard cards.
    const joiners = getDb().collection("event_joiners");
    const withCounts = await Promise.all(
      events.map(async (event) => ({
        ...event,
        joinerCount: await joiners.countDocuments({ eventId: event._id }),
      }))
    );

    res.status(200).json({
      success: true,
      message: "My events retrieved successfully",
      data: withCounts,
    });
  } catch (err) {
    next(err);
  }
});


// GET /events/joined
// Events the signed-in user has joined (via POST /events/:id/join),
// soonest first. Requires authentication.
router.get("/joined", requireAuth, async (req, res, next) => {
  try {
    const joiners = await getDb()
      .collection(JOINERS_COLLECTION)
      .find({ userEmail: req.auth.email })
      .toArray();

    const eventIds = joiners.map((joiner) => joiner.eventId);

    const events = eventIds.length
      ? await getDb()
          .collection("events")
          .find({ _id: { $in: eventIds } })
          .sort({ eventDate: 1 })
          .toArray()
      : [];

    res.status(200).json({
      success: true,
      message: "Joined events retrieved successfully",
      data: events,
    });
  } catch (err) {
    next(err);
  }
});


// GET /events/:id
// Retrieves a single event by its MongoDB ObjectId.
router.get("/:id", async (req, res, next) => {
  try {
    const { id } = req.params;

    // Validate the MongoDB ObjectId before querying.
    if (!ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid event ID",
      });
    }

    const event = await getDb()
      .collection("events")
      .findOne({ _id: new ObjectId(id) });

    if (!event) {
      return res.status(404).json({
        success: false,
        message: "Event not found",
      });
    }

    // Additive joiner count (public information, used by the detail page).
    const joinerCount = await getDb()
      .collection(JOINERS_COLLECTION)
      .countDocuments({ eventId: event._id });

    res.status(200).json({
      success: true,
      message: "Event retrieved successfully",
      data: { ...event, joinerCount },
    });
  } catch (err) {
    next(err);
  }
});


// GET /events/:id/join-state
// Whether the signed-in user has joined this event (+ the joiner count).
// Authentication is optional: guests simply get joined: false.
router.get("/:id/join-state", async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid event ID",
      });
    }

    const eventId = new ObjectId(id);
    const joiners = getDb().collection(JOINERS_COLLECTION);

    const joinerCount = await joiners.countDocuments({ eventId });
    const joined = req.auth
      ? (await joiners.countDocuments({
          eventId,
          userEmail: req.auth.email,
        })) > 0
      : false;

    res.status(200).json({
      success: true,
      message: "Join state retrieved successfully",
      data: { joined, joinerCount },
    });
  } catch (err) {
    next(err);
  }
});


// POST /events/:id/join
// Signs the authenticated user up for an event. Creates a persistent
// relationship in the `event_joiners` collection (unique per user+event),
// so joining survives sign-outs and device changes — never localStorage.
router.post("/:id/join", requireAuth, async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid event ID",
      });
    }

    const eventId = new ObjectId(id);

    // Only real events can be joined.
    const event = await getDb()
      .collection("events")
      .findOne({ _id: eventId }, { projection: { _id: 1 } });
    if (!event) {
      return res.status(404).json({
        success: false,
        message: "Event not found",
      });
    }

    // Created-once relationship; the unique index in index.js backstops
    // concurrent duplicates. Re-joining is idempotent, not an error.
    await getDb()
      .collection(JOINERS_COLLECTION)
      .updateOne(
        { eventId, userEmail: req.auth.email },
        {
          $setOnInsert: {
            eventId,
            userEmail: req.auth.email,
            joinedAt: new Date().toISOString(),
          },
        },
        { upsert: true }
      );

    const joinerCount = await getDb()
      .collection(JOINERS_COLLECTION)
      .countDocuments({ eventId });

    res.status(200).json({
      success: true,
      message: "Joined event successfully",
      data: { joined: true, joinerCount },
    });
  } catch (err) {
    next(err);
  }
});


// DELETE /events/:id/join
// Removes the signed-in user's join record (leaving the event).
router.delete("/:id/join", requireAuth, async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid event ID",
      });
    }

    await getDb()
      .collection(JOINERS_COLLECTION)
      .deleteOne({ eventId: new ObjectId(id), userEmail: req.auth.email });

    const joinerCount = await getDb()
      .collection(JOINERS_COLLECTION)
      .countDocuments({ eventId: new ObjectId(id) });

    res.status(200).json({
      success: true,
      message: "Left event successfully",
      data: { joined: false, joinerCount },
    });
  } catch (err) {
    next(err);
  }
});


// PUT /events/:id
// Updates an event. Requires authentication, and the event must belong to
// the signed-in user (organizerEmail was set server-side at creation) —
// editing someone else's event is rejected with 403 regardless of what the
// client sends.
router.put("/:id", requireAuth, async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid event ID",
      });
    }

    const events = getDb().collection("events");
    const existing = await events.findOne({ _id: new ObjectId(id) });
    if (!existing) {
      return res.status(404).json({
        success: false,
        message: "Event not found",
      });
    }

    if (existing.organizerEmail !== req.auth.email) {
      return res.status(403).json({
        success: false,
        message: "You can only manage your own events.",
      });
    }

    const { event, error } = validateEventInput(req.body ?? {});
    if (error) {
      return res.status(error.status).json({
        success: false,
        message: error.message,
      });
    }

    // organizerName/organizerEmail keep their stored values — ownership
    // cannot be transferred via an update request.
    const updated = await events.findOneAndUpdate(
      { _id: existing._id },
      { $set: { ...event, updatedAt: new Date().toISOString() } },
      { returnDocument: "after" }
    );

    res.status(200).json({
      success: true,
      message: "Event updated successfully",
      data: updated,
    });
  } catch (err) {
    next(err);
  }
});


// DELETE /events/:id
// Deletes an event. Same authorization as PUT: only the organizer may
// delete. The event's join records are removed with it.
router.delete("/:id", requireAuth, async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid event ID",
      });
    }

    const events = getDb().collection("events");
    const existing = await events.findOne({ _id: new ObjectId(id) });
    if (!existing) {
      return res.status(404).json({
        success: false,
        message: "Event not found",
      });
    }

    if (existing.organizerEmail !== req.auth.email) {
      return res.status(403).json({
        success: false,
        message: "You can only manage your own events.",
      });
    }

    const deleted = await events.deleteOne({ _id: existing._id });
    if (deleted.deletedCount === 0) {
      return res.status(500).json({
        success: false,
        message: "Event could not be deleted.",
      });
    }

    // Keep the join relationship collection consistent with the deletion.
    await getDb()
      .collection(JOINERS_COLLECTION)
      .deleteMany({ eventId: existing._id });

    res.status(200).json({
      success: true,
      message: "Event deleted successfully",
      data: existing,
    });
  } catch (err) {
    next(err);
  }
});

export default router;
