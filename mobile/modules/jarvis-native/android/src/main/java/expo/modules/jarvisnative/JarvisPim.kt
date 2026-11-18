package expo.modules.jarvisnative

import android.content.ContentProviderOperation
import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.provider.CalendarContract
import android.provider.ContactsContract
import java.util.TimeZone

// The phone's own calendar and contacts, through Android's providers: what Jarvis reads and writes
// for read_calendar, create_event, change_event and save_contact. The logic (which event, which
// date, what to say) is shared JS in core/; this file only reads and writes the stores.
object JarvisPim {
  private val CAL = CalendarContract.Calendars.CONTENT_URI

  // ---- calendars --------------------------------------------------------------------------------

  /** Calendars on the phone: id, name, account, writable, primary. Hidden ones left out. */
  fun calendars(c: Context): List<Map<String, Any?>> {
    val out = mutableListOf<Map<String, Any?>>()
    c.contentResolver.query(CAL, arrayOf(CalendarContract.Calendars._ID, CalendarContract.Calendars.CALENDAR_DISPLAY_NAME, CalendarContract.Calendars.ACCOUNT_NAME,
      CalendarContract.Calendars.ACCOUNT_TYPE, CalendarContract.Calendars.CALENDAR_ACCESS_LEVEL, CalendarContract.Calendars.IS_PRIMARY, CalendarContract.Calendars.VISIBLE),
      null, null, null)?.use { cur ->
      while (cur.moveToNext()) {
        if (cur.getInt(6) == 0) continue
        out += mapOf("id" to cur.getLong(0), "name" to (cur.getString(1) ?: ""), "account" to (cur.getString(2) ?: ""), "accountType" to (cur.getString(3) ?: ""),
          "writable" to (cur.getInt(4) >= CalendarContract.Calendars.CAL_ACCESS_CONTRIBUTOR), "primary" to (cur.getInt(5) == 1))
      }
    }
    return out
  }

  /** The "Jarvis Test" calendar (a local one, not synced): tests read and write only there. */
  fun testCalendar(c: Context): Long {
    calendars(c).firstOrNull { it["name"] == "Jarvis Test" && it["accountType"] == CalendarContract.ACCOUNT_TYPE_LOCAL }?.let { return it["id"] as Long }
    val uri = CAL.buildUpon().appendQueryParameter(CalendarContract.CALLER_IS_SYNCADAPTER, "true")
      .appendQueryParameter(CalendarContract.Calendars.ACCOUNT_NAME, "Jarvis").appendQueryParameter(CalendarContract.Calendars.ACCOUNT_TYPE, CalendarContract.ACCOUNT_TYPE_LOCAL).build()
    val v = ContentValues().apply {
      put(CalendarContract.Calendars.ACCOUNT_NAME, "Jarvis"); put(CalendarContract.Calendars.ACCOUNT_TYPE, CalendarContract.ACCOUNT_TYPE_LOCAL)
      put(CalendarContract.Calendars.NAME, "Jarvis Test"); put(CalendarContract.Calendars.CALENDAR_DISPLAY_NAME, "Jarvis Test")
      put(CalendarContract.Calendars.CALENDAR_COLOR, 0xFF16E3C1.toInt()); put(CalendarContract.Calendars.CALENDAR_ACCESS_LEVEL, CalendarContract.Calendars.CAL_ACCESS_OWNER)
      put(CalendarContract.Calendars.OWNER_ACCOUNT, "Jarvis"); put(CalendarContract.Calendars.VISIBLE, 1); put(CalendarContract.Calendars.SYNC_EVENTS, 1)
      put(CalendarContract.Calendars.CALENDAR_TIME_ZONE, TimeZone.getDefault().id)
    }
    return ContentUris.parseId(c.contentResolver.insert(uri, v)!!)
  }

  // ---- events -----------------------------------------------------------------------------------

  /** Occurrences between two times (repeating events already expanded), optionally one calendar. */
  fun events(c: Context, from: Long, to: Long, onlyCalendar: Long?): List<Map<String, Any?>> {
    val b = CalendarContract.Instances.CONTENT_URI.buildUpon()
    ContentUris.appendId(b, from); ContentUris.appendId(b, to)
    val cols = arrayOf(CalendarContract.Instances.EVENT_ID, CalendarContract.Instances.BEGIN, CalendarContract.Instances.END, CalendarContract.Instances.TITLE,
      CalendarContract.Instances.EVENT_LOCATION, CalendarContract.Instances.ALL_DAY, CalendarContract.Instances.CALENDAR_ID, CalendarContract.Instances.CALENDAR_DISPLAY_NAME,
      CalendarContract.Instances.RRULE, CalendarContract.Instances.DESCRIPTION, CalendarContract.Instances.STATUS, CalendarContract.Instances.VISIBLE, CalendarContract.Instances.ORIGINAL_ID,
      CalendarContract.Instances.AVAILABILITY, CalendarContract.Instances.SELF_ATTENDEE_STATUS)
    val sel = if (onlyCalendar != null) "${CalendarContract.Instances.CALENDAR_ID} = ?" else null
    val args = if (onlyCalendar != null) arrayOf(onlyCalendar.toString()) else null
    val out = mutableListOf<Map<String, Any?>>()
    c.contentResolver.query(b.build(), cols, sel, args, "${CalendarContract.Instances.BEGIN} ASC")?.use { cur ->
      while (cur.moveToNext()) {
        if (cur.getInt(11) == 0 || cur.getInt(10) == CalendarContract.Events.STATUS_CANCELED) continue
        val allDay = cur.getInt(5) == 1
        // All-day events are stored in UTC midnights: shift them to local midnights.
        val tz = TimeZone.getDefault()
        val start = if (allDay) cur.getLong(1) - tz.getOffset(cur.getLong(1)) else cur.getLong(1)
        val end = if (allDay) cur.getLong(2) - tz.getOffset(cur.getLong(2)) else cur.getLong(2)
        val eventId = cur.getLong(0)
        out += mapOf("id" to "$eventId:${cur.getLong(1)}", "eventId" to eventId, "start" to start.toDouble(), "end" to end.toDouble(),
          "title" to (cur.getString(3) ?: ""), "place" to (cur.getString(4) ?: ""), "allDay" to allDay, "calendarId" to cur.getLong(6),
          // An occurrence already edited is its own row (ORIGINAL_ID set, no RRULE): changed directly.
          "calendar" to (cur.getString(7) ?: ""), "recurring" to !cur.getString(8).isNullOrBlank(), "notes" to (cur.getString(9) ?: ""),
          "instanceStart" to cur.getLong(1).toDouble(),
          // Marked free, or an invitation the user declined: not busy for a friend's question.
          "busy" to (cur.getInt(13) != CalendarContract.Events.AVAILABILITY_FREE && cur.getInt(14) != CalendarContract.Attendees.ATTENDEE_STATUS_DECLINED))
      }
    }
    return out
  }

  /** One event as stored now (the read-back after a write): null when it is gone. */
  fun event(c: Context, eventId: Long): Map<String, Any?>? {
    c.contentResolver.query(ContentUris.withAppendedId(CalendarContract.Events.CONTENT_URI, eventId),
      arrayOf(CalendarContract.Events.TITLE, CalendarContract.Events.DTSTART, CalendarContract.Events.DTEND, CalendarContract.Events.EVENT_LOCATION, CalendarContract.Events.DELETED, CalendarContract.Events.CALENDAR_ID, CalendarContract.Events.STATUS, CalendarContract.Events.ORGANIZER),
      null, null, null)?.use { cur ->
      if (!cur.moveToFirst() || cur.getInt(4) == 1 || cur.getInt(6) == CalendarContract.Events.STATUS_CANCELED) return null
      val calendarId = cur.getLong(5)
      val organizer = cur.getString(7) ?: ""
      val owner = owner(c, calendarId)
      // A calendar shared with the user (a family or team calendar) has the group as owner, not the
      // user's account: nothing there counts as the user's own.
      val own = owner.isNotBlank() && owner.equals(accountName(c, calendarId), ignoreCase = true) || accountType(c, calendarId) == CalendarContract.ACCOUNT_TYPE_LOCAL
      return mapOf("eventId" to eventId, "title" to (cur.getString(0) ?: ""), "start" to cur.getLong(1).toDouble(), "end" to cur.getLong(2).toDouble(),
        "place" to (cur.getString(3) ?: ""), "calendarId" to calendarId, "organizer" to organizer,
        "mine" to (own && (organizer.isBlank() || organizer.equals(owner, ignoreCase = true))), "guests" to guests(c, eventId, owner))
    }
    return null
  }

  /** The calendar's owner account (the user's address on a Google calendar). */
  private fun owner(c: Context, calendarId: Long): String {
    c.contentResolver.query(ContentUris.withAppendedId(CAL, calendarId), arrayOf(CalendarContract.Calendars.OWNER_ACCOUNT), null, null, null)?.use { cur -> if (cur.moveToFirst()) return cur.getString(0) ?: "" }
    return ""
  }

  private fun accountName(c: Context, calendarId: Long): String {
    c.contentResolver.query(ContentUris.withAppendedId(CAL, calendarId), arrayOf(CalendarContract.Calendars.ACCOUNT_NAME), null, null, null)?.use { cur -> if (cur.moveToFirst()) return cur.getString(0) ?: "" }
    return ""
  }
  private fun accountType(c: Context, calendarId: Long): String {
    c.contentResolver.query(ContentUris.withAppendedId(CAL, calendarId), arrayOf(CalendarContract.Calendars.ACCOUNT_TYPE), null, null, null)?.use { cur -> if (cur.moveToFirst()) return cur.getString(0) ?: "" }
    return ""
  }

  /** People other than the user on an event: changing it would notify them through the calendar's server. */
  private fun guests(c: Context, eventId: Long, owner: String): Int {
    var n = 0
    c.contentResolver.query(CalendarContract.Attendees.CONTENT_URI, arrayOf(CalendarContract.Attendees.ATTENDEE_EMAIL), "${CalendarContract.Attendees.EVENT_ID} = ?", arrayOf(eventId.toString()), null)?.use { cur ->
      while (cur.moveToNext()) { val e = cur.getString(0) ?: ""; if (e.isNotBlank() && !e.equals(owner, ignoreCase = true)) n++ }
    }
    return n
  }

  /** Jarvis changes only the user's own events with nobody else on them (v1: CONTACTS-CALENDAR.html). */
  private fun ownedAlone(c: Context, eventId: Long) {
    val e = event(c, eventId) ?: throw IllegalStateException("That event is gone.")
    if (e["mine"] != true) throw IllegalStateException("That event was made by someone else: change it in the calendar app.")
    if ((e["guests"] as Int) > 0) throw IllegalStateException("That event has other guests: change it in the calendar app, which tells them.")
  }

  private fun writable(c: Context, calendarId: Long) = calendars(c).any { it["id"] == calendarId && it["writable"] == true }

  fun create(c: Context, calendarId: Long, title: String, start: Long, end: Long, place: String?, notes: String?): Long {
    require(writable(c, calendarId)) { "That calendar cannot be written." }
    val v = ContentValues().apply {
      put(CalendarContract.Events.CALENDAR_ID, calendarId); put(CalendarContract.Events.TITLE, title)
      put(CalendarContract.Events.DTSTART, start); put(CalendarContract.Events.DTEND, end); put(CalendarContract.Events.EVENT_TIMEZONE, TimeZone.getDefault().id)
      if (!place.isNullOrBlank()) put(CalendarContract.Events.EVENT_LOCATION, place)
      if (!notes.isNullOrBlank()) put(CalendarContract.Events.DESCRIPTION, notes)
    }
    return ContentUris.parseId(c.contentResolver.insert(CalendarContract.Events.CONTENT_URI, v)!!)
  }

  /**
   * Moves, renames or changes the place. A repeating event changes for this occurrence only: an
   * exception row (Android's way), the rest of the series stays as it is.
   */
  fun update(c: Context, eventId: Long, instanceStart: Long, recurring: Boolean, title: String?, start: Long?, end: Long?, place: String?): Long {
    val e = event(c, eventId) ?: throw IllegalStateException("That event is gone.")
    require(writable(c, e["calendarId"] as Long)) { "That calendar cannot be written." }
    ownedAlone(c, eventId)
    val v = ContentValues().apply {
      if (title != null) put(CalendarContract.Events.TITLE, title)
      if (start != null) put(CalendarContract.Events.DTSTART, start)
      if (end != null) put(CalendarContract.Events.DTEND, end)
      if (place != null) put(CalendarContract.Events.EVENT_LOCATION, place)
    }
    if (!recurring) {
      c.contentResolver.update(ContentUris.withAppendedId(CalendarContract.Events.CONTENT_URI, eventId), v, null, null)
      return eventId
    }
    v.put(CalendarContract.Events.ORIGINAL_INSTANCE_TIME, instanceStart)
    if (start != null && end == null || start == null && end != null) throw IllegalArgumentException("A move needs the new start and end.")
    return ContentUris.parseId(c.contentResolver.insert(ContentUris.withAppendedId(CalendarContract.Events.CONTENT_EXCEPTION_URI, eventId), v)!!)
  }

  /** Cancels: deletes a single event, or cancels this occurrence of a repeating one. */
  fun cancel(c: Context, eventId: Long, instanceStart: Long, recurring: Boolean) {
    val e = event(c, eventId) ?: return
    require(writable(c, e["calendarId"] as Long)) { "That calendar cannot be written." }
    ownedAlone(c, eventId)
    if (!recurring) {
      // Deleting an edited occurrence would bring the original back: mark it cancelled instead.
      val isException = c.contentResolver.query(ContentUris.withAppendedId(CalendarContract.Events.CONTENT_URI, eventId), arrayOf(CalendarContract.Events.ORIGINAL_ID), null, null, null)?.use { cur -> cur.moveToFirst() && !cur.isNull(0) } == true
      if (isException) c.contentResolver.update(ContentUris.withAppendedId(CalendarContract.Events.CONTENT_URI, eventId), ContentValues().apply { put(CalendarContract.Events.STATUS, CalendarContract.Events.STATUS_CANCELED) }, null, null)
      else c.contentResolver.delete(ContentUris.withAppendedId(CalendarContract.Events.CONTENT_URI, eventId), null, null)
      return
    }
    val v = ContentValues().apply { put(CalendarContract.Events.ORIGINAL_INSTANCE_TIME, instanceStart); put(CalendarContract.Events.STATUS, CalendarContract.Events.STATUS_CANCELED) }
    c.contentResolver.insert(ContentUris.withAppendedId(CalendarContract.Events.CONTENT_EXCEPTION_URI, eventId), v) ?: throw IllegalStateException("This occurrence could not be cancelled.")
  }

  // ---- contacts ---------------------------------------------------------------------------------

  /** A contact's fields as stored (the "before" of a change, and the read-back after it). */
  fun contact(c: Context, contactId: Long): Map<String, Any?>? {
    val phones = mutableListOf<String>(); val emails = mutableListOf<String>(); val addresses = mutableListOf<String>()
    var name: String? = null; var birthday: String? = null; var nickname: String? = null; var company: String? = null
    c.contentResolver.query(ContactsContract.Data.CONTENT_URI, arrayOf(ContactsContract.Data.MIMETYPE, ContactsContract.Data.DATA1, ContactsContract.Data.DATA2),
      "${ContactsContract.Data.CONTACT_ID} = ?", arrayOf(contactId.toString()), null)?.use { cur ->
      while (cur.moveToNext()) {
        val v = cur.getString(1) ?: continue
        when (cur.getString(0)) {
          ContactsContract.CommonDataKinds.StructuredName.CONTENT_ITEM_TYPE -> name = name ?: v
          ContactsContract.CommonDataKinds.Phone.CONTENT_ITEM_TYPE -> if (v !in phones) phones += v
          ContactsContract.CommonDataKinds.Email.CONTENT_ITEM_TYPE -> if (v !in emails) emails += v
          ContactsContract.CommonDataKinds.StructuredPostal.CONTENT_ITEM_TYPE -> if (v !in addresses) addresses += v
          ContactsContract.CommonDataKinds.Nickname.CONTENT_ITEM_TYPE -> nickname = v
          ContactsContract.CommonDataKinds.Organization.CONTENT_ITEM_TYPE -> company = v
          ContactsContract.CommonDataKinds.Event.CONTENT_ITEM_TYPE -> if (cur.getInt(2) == ContactsContract.CommonDataKinds.Event.TYPE_BIRTHDAY) birthday = v
        }
      }
    }
    if (name == null && phones.isEmpty() && emails.isEmpty()) return null
    return mapOf("id" to contactId, "name" to name, "phones" to phones, "emails" to emails, "addresses" to addresses, "birthday" to birthday, "nickname" to nickname, "company" to company)
  }

  /** The account new contacts go to: the Google account the phone's contacts already use, else the phone. */
  private fun account(c: Context): Pair<String?, String?> {
    c.contentResolver.query(ContactsContract.RawContacts.CONTENT_URI, arrayOf(ContactsContract.RawContacts.ACCOUNT_NAME, ContactsContract.RawContacts.ACCOUNT_TYPE),
      "${ContactsContract.RawContacts.ACCOUNT_TYPE} = ? AND ${ContactsContract.RawContacts.DELETED} = 0", arrayOf("com.google"), null)?.use { cur ->
      if (cur.moveToFirst()) return cur.getString(0) to cur.getString(1)
    }
    return null to null
  }

  /**
   * Saves a contact. contactId null = a new contact. A phone or email is added; with `replace` it
   * takes the place of the first one. Birthday as YYYY-MM-DD or --MM-DD. Fields not given stay.
   */
  fun saveContact(c: Context, contactId: Long?, name: String?, phone: String?, email: String?, address: String?, birthday: String?, nickname: String?, company: String?, replace: Boolean, local: Boolean = false, old: Map<String, String?> = emptyMap()): Long {
    val ops = ArrayList<ContentProviderOperation>()
    val cr = c.contentResolver
    var rawId: Long? = null
    if (contactId != null) {
      // The card the user owns (Google or the phone), never one another app keeps (WhatsApp, Exchange).
      cr.query(ContactsContract.RawContacts.CONTENT_URI, arrayOf(ContactsContract.RawContacts._ID, ContactsContract.RawContacts.ACCOUNT_TYPE), "${ContactsContract.RawContacts.CONTACT_ID} = ? AND ${ContactsContract.RawContacts.DELETED} = 0",
        arrayOf(contactId.toString()), null)?.use { cur ->
        var best = -1
        while (cur.moveToNext()) {
          val type = cur.getString(1)
          // The user's own cards: Google, the phone (no account, or a maker's local one such as
          // Samsung's vnd.sec.contact.phone). Never one a messaging app or a work server keeps.
          val rank = when {
            type == "com.google" -> 0
            type == null -> 1
            Regex("local|vnd\\.sec\\.contact\\.phone|\\.phone$", RegexOption.IGNORE_CASE).containsMatchIn(type) -> 2
            else -> 9
          }
          if (rank < 9 && (best < 0 || rank < best)) { best = rank; rawId = cur.getLong(0) }
        }
      }
      if (rawId == null) throw IllegalStateException("That contact is kept by another app: change it there.")
    }
    fun insertData(mime: String, vararg kv: Pair<String, Any>) {
      val b = ContentProviderOperation.newInsert(ContactsContract.Data.CONTENT_URI)
      if (rawId != null) b.withValue(ContactsContract.Data.RAW_CONTACT_ID, rawId) else b.withValueBackReference(ContactsContract.Data.RAW_CONTACT_ID, 0)
      b.withValue(ContactsContract.Data.MIMETYPE, mime)
      for ((k, v) in kv) b.withValue(k, v)
      ops += b.build()
    }
    // One value replaced: the row that holds the old value the card showed (or, for single fields,
    // the one row of that kind); else the value is added. `type` limits the rows (birthday only).
    fun setData(mime: String, value: String, replaceFirst: Boolean, vararg extra: Pair<String, Any>, oldValue: String? = null, type: Int? = null) {
      if (rawId != null && replaceFirst) {
        var dataId: Long? = null
        val sel = StringBuilder("${ContactsContract.Data.RAW_CONTACT_ID} = ? AND ${ContactsContract.Data.MIMETYPE} = ?")
        val args = mutableListOf(rawId.toString(), mime)
        if (oldValue != null) { sel.append(" AND ${ContactsContract.Data.DATA1} = ?"); args += oldValue }
        if (type != null) { sel.append(" AND ${ContactsContract.Data.DATA2} = ?"); args += type.toString() }
        cr.query(ContactsContract.Data.CONTENT_URI, arrayOf(ContactsContract.Data._ID), sel.toString(), args.toTypedArray(), null)?.use { cur -> if (cur.moveToFirst()) dataId = cur.getLong(0) }
        if (dataId != null) {
          ops += ContentProviderOperation.newUpdate(ContentUris.withAppendedId(ContactsContract.Data.CONTENT_URI, dataId!!)).withValue(ContactsContract.Data.DATA1, value).build()
          return
        }
      }
      insertData(mime, ContactsContract.Data.DATA1 to value, *extra)
    }
    if (rawId == null) {
      // A test contact stays on the phone (no account): it never syncs to the user's Google contacts.
      val (accName, accType) = if (local) null to null else account(c)
      ops += ContentProviderOperation.newInsert(ContactsContract.RawContacts.CONTENT_URI)
        .withValue(ContactsContract.RawContacts.ACCOUNT_NAME, accName).withValue(ContactsContract.RawContacts.ACCOUNT_TYPE, accType).build()
      insertData(ContactsContract.CommonDataKinds.StructuredName.CONTENT_ITEM_TYPE, ContactsContract.CommonDataKinds.StructuredName.DISPLAY_NAME to (name ?: "New contact"))
    } else if (!name.isNullOrBlank()) setData(ContactsContract.CommonDataKinds.StructuredName.CONTENT_ITEM_TYPE, name, true)
    // A replace only touches the exact old value shown on the card; none shown = added.
    if (!phone.isNullOrBlank()) setData(ContactsContract.CommonDataKinds.Phone.CONTENT_ITEM_TYPE, phone, replace && old["phone"] != null, ContactsContract.CommonDataKinds.Phone.TYPE to ContactsContract.CommonDataKinds.Phone.TYPE_MOBILE, oldValue = old["phone"])
    if (!email.isNullOrBlank()) setData(ContactsContract.CommonDataKinds.Email.CONTENT_ITEM_TYPE, email, replace && old["email"] != null, ContactsContract.CommonDataKinds.Email.TYPE to ContactsContract.CommonDataKinds.Email.TYPE_HOME, oldValue = old["email"])
    if (!address.isNullOrBlank()) setData(ContactsContract.CommonDataKinds.StructuredPostal.CONTENT_ITEM_TYPE, address, replace && old["address"] != null, ContactsContract.CommonDataKinds.StructuredPostal.TYPE to ContactsContract.CommonDataKinds.StructuredPostal.TYPE_HOME, oldValue = old["address"])
    if (!nickname.isNullOrBlank()) setData(ContactsContract.CommonDataKinds.Nickname.CONTENT_ITEM_TYPE, nickname, true)
    if (!company.isNullOrBlank()) setData(ContactsContract.CommonDataKinds.Organization.CONTENT_ITEM_TYPE, company, true)
    if (!birthday.isNullOrBlank()) setData(ContactsContract.CommonDataKinds.Event.CONTENT_ITEM_TYPE, birthday, true, ContactsContract.CommonDataKinds.Event.TYPE to ContactsContract.CommonDataKinds.Event.TYPE_BIRTHDAY, type = ContactsContract.CommonDataKinds.Event.TYPE_BIRTHDAY)
    val res = cr.applyBatch(ContactsContract.AUTHORITY, ops)
    val raw = rawId ?: ContentUris.parseId(res[0].uri!!)
    // The contact id of the raw contact (new contacts get one once Android aggregates them).
    cr.query(ContactsContract.RawContacts.CONTENT_URI, arrayOf(ContactsContract.RawContacts.CONTACT_ID), "${ContactsContract.RawContacts._ID} = ?", arrayOf(raw.toString()), null)?.use { cur ->
      if (cur.moveToFirst()) return cur.getLong(0)
    }
    return contactId ?: -1
  }

  /**
   * Deletes a test contact Jarvis made: only phone-only cards named "Jarvis Test ...". Android may
   * have merged one with a real person's card; the real person's raw contacts are never touched.
   */
  fun deleteContact(c: Context, contactId: Long): Int =
    c.contentResolver.delete(ContactsContract.RawContacts.CONTENT_URI,
      "${ContactsContract.RawContacts.CONTACT_ID} = ? AND ${ContactsContract.RawContacts.ACCOUNT_TYPE} IS NULL AND ${ContactsContract.RawContacts.DISPLAY_NAME_PRIMARY} LIKE 'Jarvis Test%'",
      arrayOf(contactId.toString()))
}
