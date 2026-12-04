// ==========================================
// CONFIGURATION
// To set your credentials, go to:
// Project Settings → Script Properties → Add:
//   SUPABASE_URL = https://your-project.supabase.co
//   SUPABASE_KEY = your-service-role-or-sb_secret-key
//   ALERT_EMAIL  = (optional) email address for throttled ERROR alerts
// ==========================================

var CONFIG_ = null; // read once per execution, not on every request

function getConfig_() {
  if (CONFIG_) return CONFIG_;
  var props = PropertiesService.getScriptProperties();
  var url = (props.getProperty('SUPABASE_URL') || '').trim().replace(/\/+$/, '');
  var key = (props.getProperty('SUPABASE_KEY') || '').trim();
  if (!url || !key) {
    throw new Error('SUPABASE_URL and SUPABASE_KEY must be set in Script Properties.');
  }
  CONFIG_ = { url: url, key: key };
  return CONFIG_;
}

var BATCH_SIZE = 50;
var SOURCE_SHEET_NAME = 'Form responses 1'; // Google Form answers → Supabase
var MIRROR_SHEET_NAME = 'CRM Mirror';       // Supabase → read-only sheet

// Limits for execution
var MAX_EXECUTION_TIME = 4.5 * 60 * 1000; // 4.5 minutes in milliseconds
var START_TIME = Date.now();
var SCRIPT_LOCK_TIMEOUT_MS = 30000;       // 30 seconds lock wait

// Retry settings for API calls
var MAX_RETRIES = 3;
var RETRY_BASE_DELAY_MS = 1000; // 1 second base, doubles on each retry

// Global cache for Course Name -> ID mapping (and metadata for active/archived matching)
var COURSE_CACHE = {};
var COURSE_META_CACHE = {};

/**
 * Runs fn() while holding the script-wide lock so overlapping triggers or manual
 * runs cannot race on Supabase writes or the CRM Mirror sheet.
 */
function withScriptLock_(name, fn, options) {
  var opts = options || {};
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(SCRIPT_LOCK_TIMEOUT_MS)) {
    log_(name + ': could not acquire script lock within ' + (SCRIPT_LOCK_TIMEOUT_MS / 1000) + 's; skipping overlapping run.', opts.errorOnSkip ? 'ERROR' : 'WARN');
    if (typeof opts.onSkip === 'function') {
      try { opts.onSkip(); } catch (ignore) {}
    }
    if (opts.toastOnSkip) {
      try {
        SpreadsheetApp.getActiveSpreadsheet().toast('Another CRM Sync job is already running. Please try again shortly.', 'CRM Sync');
      } catch (ignore) {}
    }
    return false;
  }
  try {
    fn();
    return true;
  } finally {
    lock.releaseLock();
  }
}

/**
 * Schedules a single deduplicated 2-minute catch-up trigger when onFormSubmit
 * hits a lock timeout (e.g. during an hourly CRM Mirror refresh).
 */
function scheduleRecentRetry_() {
  try {
    var existing = ScriptApp.getProjectTriggers();
    for (var i = 0; i < existing.length; i++) {
      if (existing[i].getHandlerFunction() === 'syncAllRecentRetry_') return;
    }
    ScriptApp.newTrigger('syncAllRecentRetry_')
      .timeBased()
      .after(2 * 60 * 1000)
      .create();
    log_('Scheduled one-shot syncAllRecentRetry_ in 2 minutes after lock contention.', 'WARN');
  } catch (err) {
    log_('Failed to schedule syncAllRecentRetry_: ' + err, 'ERROR');
  }
}

/**
 * One-shot retry handler created by scheduleRecentRetry_(). Cleans up its own trigger.
 */
function syncAllRecentRetry_(e) {
  try {
    var triggers = ScriptApp.getProjectTriggers();
    for (var i = 0; i < triggers.length; i++) {
      if ((e && e.triggerUid && triggers[i].getUniqueId() === e.triggerUid) ||
          triggers[i].getHandlerFunction() === 'syncAllRecentRetry_') {
        ScriptApp.deleteTrigger(triggers[i]);
      }
    }
  } catch (ignore) {}
  syncAllRecent();
}

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('🔄 CRM Sync (v2.6)')
    .addItem('⬇️ Refresh CRM Mirror now', 'syncFromSupabase')
    .addItem('🩺 Sync Health Check', 'runSyncHealthCheck')
    .addSeparator()
    .addItem('📞 Sync Missing Phone Numbers', 'syncMissingPhoneNumbers')
    .addItem('⬆️ Upload the last 20 to Supabase', 'syncAllRecent')
    .addItem('⬆️ Export ALL answers to Supabase', 'startFullSync')
    .addSeparator()
    .addItem('🌐 Find missing languages (preview)', 'previewMissingLanguages')
    .addItem('🌐 Add missing languages', 'addMissingLanguages')
    .addSeparator()
    .addItem('🛠 Settings: Triggers (Automation)', 'setupTriggers')
    .addToUi();
}

// ==========================================
// FORM → SUPABASE (Upload)
// ==========================================

/**
 * Helper to identify phone/mobile header names in English, Russian, Ukrainian, etc.
 * Rejects non-phone headers containing generic words like "number" or "contact"
 * (e.g. "House number", "Reference number", "Emergency contact name").
 */
function isPhoneHeader_(h) {
  if (!h) return false;
  var s = String(h).trim().toLowerCase();
  if (
    /\b(ppsn?|eircode|score|house|flat|apt|apartment|street|address|reference|ref|passport|account|card|order|serial|ticket|emergency|method|preference|consent|email|name)\b/.test(s) ||
    /(дома|квартир|паспорт|адрес|почт|имя|ім'я)/.test(s)
  ) {
    return false;
  }
  return (
    s.indexOf('phone') !== -1 ||
    s.indexOf('mobile') !== -1 ||
    s.indexOf('cell') !== -1 ||
    s.indexOf('whatsapp') !== -1 ||
    s.indexOf('телефон') !== -1 ||
    s.indexOf('мобильн') !== -1 ||
    s.indexOf('мобільн') !== -1 ||
    /\btel\.?(?:ephone)?\b/.test(s) ||
    /(^|[\s(\/.,_-])тел\.?($|[\s)\/.,_-])/.test(s) ||
    /\bcontact\s*(no\.?|num(?:ber)?)\b/.test(s) ||
    /контакт\S*\s+номер/.test(s)
  );
}

/**
 * Helper to compare first/last names flexibly (ignoring punctuation, case, order).
 */
function areNamesSimilar_(firstName1, lastName1, firstName2, lastName2) {
  var f1 = String(firstName1 || "").trim().toLowerCase().replace(/[^a-z0-9\u0400-\u04FF]/g, '');
  var l1 = String(lastName1 || "").trim().toLowerCase().replace(/[^a-z0-9\u0400-\u04FF]/g, '');
  var f2 = String(firstName2 || "").trim().toLowerCase().replace(/[^a-z0-9\u0400-\u04FF]/g, '');
  var l2 = String(lastName2 || "").trim().toLowerCase().replace(/[^a-z0-9\u0400-\u04FF]/g, '');
  
  if (!f1 || !l1 || !f2 || !l2) return false;
  if (f1 === f2 && l1 === l2) return true;
  if (f1 === l2 && l1 === f2) return true;
  
  var full1 = f1 + l1;
  var full2 = f2 + l2;
  var full2Swap = l2 + f2;
  if (full1 === full2 || full1 === full2Swap) return true;
  
  return false;
}

// Student fields in the registration form, checked in this order (lower-cased header).
var FIELD_MATCHERS_ = [
  ['email',     function (h) { return /mail|почта/.test(h) || h === 'username'; }],
  ['timestamp', function (h) { return /timestamp|отметка|дата подачи|submission/.test(h); }],
  ['firstName', function (h) { return /first name|first_name/.test(h) || h === 'имя' || h === 'firstname' || h === 'first-name'; }],
  ['lastName',  function (h) { return /last name|last_name|surname/.test(h) || h === 'фамилия' || h === 'lastname' || h === 'last-name'; }],
  ['phone',     isPhoneHeader_],
  ['dob',       function (h) { return /dob|birth|рождения/.test(h); }],
  ['eircode',   function (h) { return /eircode|postcode|zip|индекс|postal/.test(h); }],
  ['address',   function (h) { return /address|адрес|street/.test(h); }]
];
// Other questions that are not courses.
var OTHER_NON_COURSE_RE_ = /@|score|балл|full ?name|consent|gdpr|agreement|согласие|gender|пол|age|возраст|pps|comment|notes|комментар|feedback|nationality|гражданство/;

function matchField_(h) {
  for (var i = 0; i < FIELD_MATCHERS_.length; i++) {
    if (FIELD_MATCHERS_[i][1](h)) return FIELD_MATCHERS_[i][0];
  }
  return null;
}

/**
 * True when a header is a student field or other metadata rather than a course.
 */
function isNonCourseHeader_(header) {
  var h = String(header || '').trim().toLowerCase();
  return !h || h === 'фио' || !!matchField_(h) || OTHER_NON_COURSE_RE_.test(h);
}

/**
 * Finds the column index of each student field, plus the course columns.
 */
function getSourceHeaderMap_(headers) {
  var map = {
    timestamp: -1, firstName: -1, lastName: -1, phone: -1, email: -1,
    address: -1, eircode: -1, dob: -1, emailIndices: [], courseIndices: []
  };
  var known = {};

  for (var c = 0; c < headers.length; c++) {
    var h = String(headers[c] || '').trim().toLowerCase();
    if (!h) continue;
    var field = matchField_(h);
    if (field) {
      if (map[field] === -1) map[field] = c;
      if (field === 'email') map.emailIndices.push(c);
      known[c] = true;
    } else if (isNonCourseHeader_(h)) {
      known[c] = true;
    }
  }

  // Default Google Form layout as a fallback, only for columns nothing else claimed.
  ['timestamp', 'firstName', 'lastName', 'phone', 'email', 'address', 'eircode', 'dob'].forEach(function (field, i) {
    if (map[field] === -1 && i < headers.length && !known[i]) {
      map[field] = i;
      if (field === 'email') map.emailIndices.push(i);
    }
    if (map[field] !== -1) known[map[field]] = true;
  });

  for (var i = 0; i < headers.length; i++) {
    if (!known[i] && !isNonCourseHeader_(headers[i])) map.courseIndices.push(i);
  }
  return map;
}

/**
 * First non-empty email in the row (lower-cased), or ''.
 */
function getRowEmail_(row, headerMap) {
  for (var i = 0; i < headerMap.emailIndices.length; i++) {
    var v = String(row[headerMap.emailIndices[i]] || '').trim();
    if (v) return v.toLowerCase();
  }
  return '';
}

/**
 * Triggered on Form Submit. Syncs just the new row.
 * If another job holds the script lock, schedules a 2-minute one-shot retry so the submission is never missed.
 */
function onFormSubmit(e) {
  var startedAt = new Date().toISOString();
  withScriptLock_('onFormSubmit', function () {
    try {
      if (!e || !e.range) {
        log_('onFormSubmit: Event object or range is missing', 'WARN');
        recordSyncRun_('onFormSubmit', 'warn', startedAt, { errorMessage: 'Missing event object or range' });
        return;
      }
      var sheet = e.range.getSheet();
      if (sheet.getName() !== SOURCE_SHEET_NAME) {
        Logger.log('onFormSubmit: sheet "' + sheet.getName() + '" is not "' + SOURCE_SHEET_NAME + '", skipping.');
        return;
      }

      warmUpCourseCache();
      var row = e.range.getRow();
      var stats = syncRowsRange(sheet, row, row);
      var status = stats.createdCourses.length > 0 ? 'warn' : 'ok';
      log_('onFormSubmit: row ' + row + ' synced (' + stats.processedCount + ' processed)', 'INFO');
      recordSyncRun_('onFormSubmit', status, startedAt, {
        processedCount: stats.processedCount,
        skippedCount: stats.skippedCount,
        createdCourses: stats.createdCourses,
        details: { row: row, enrollmentsUpserted: stats.enrollmentsCount }
      });
    } catch (err) {
      log_('onFormSubmit error: ' + err + (err.stack ? '\nStack: ' + err.stack : ''), 'ERROR');
      recordSyncRun_('onFormSubmit', 'error', startedAt, { errorMessage: String(err) });
    }
  }, {
    errorOnSkip: false,
    onSkip: function () {
      scheduleRecentRetry_();
      recordSyncRun_('onFormSubmit', 'warn', startedAt, {
        skippedCount: 1,
        errorMessage: 'Lock busy; scheduled 2-minute catch-up retry'
      });
    }
  });
}

/**
 * Triggers periodically (hourly safety net) or manually. Syncs the last 20 entries.
 */
function syncAllRecent() {
  var startedAt = new Date().toISOString();
  withScriptLock_('syncAllRecent', function () {
    try {
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var sheet = ss.getSheetByName(SOURCE_SHEET_NAME);
      if (!sheet) {
        ss.toast('Sheet "' + SOURCE_SHEET_NAME + '" not found.', 'Error');
        recordSyncRun_('syncAllRecent', 'error', startedAt, { errorMessage: 'Source sheet not found: ' + SOURCE_SHEET_NAME });
        return;
      }

      var lastRow = sheet.getLastRow();
      if (lastRow < 2) {
        recordSyncRun_('syncAllRecent', 'ok', startedAt, { processedCount: 0 });
        return;
      }
      warmUpCourseCache();
      var startRow = Math.max(2, lastRow - 20);
      var stats = syncRowsRange(sheet, startRow, lastRow);
      var status = stats.createdCourses.length > 0 ? 'warn' : 'ok';
      recordSyncRun_('syncAllRecent', status, startedAt, {
        processedCount: stats.processedCount,
        skippedCount: stats.skippedCount,
        createdCourses: stats.createdCourses,
        details: { startRow: startRow, endRow: lastRow, enrollmentsUpserted: stats.enrollmentsCount }
      });
      ss.toast('The last rows have been uploaded to Supabase!', 'CRM Sync');
    } catch (err) {
      log_('syncAllRecent error: ' + err + (err.stack ? '\nStack: ' + err.stack : ''), 'ERROR');
      recordSyncRun_('syncAllRecent', 'error', startedAt, { errorMessage: String(err) });
      throw err;
    }
  }, { toastOnSkip: true });
}

/**
 * Entry point for full sync to reset properties.
 */
function startFullSync() {
  PropertiesService.getScriptProperties().deleteProperty('SYNC_START_ROW');
  syncAllRowsBatched();
}

/**
 * Resume function for the time-based trigger.
 */
function resumeSyncAllRowsBatched(e) {
  if (e && e.triggerUid) {
    var triggers = ScriptApp.getProjectTriggers();
    for (var i = 0; i < triggers.length; i++) {
      if (triggers[i].getUniqueId() === e.triggerUid) {
        ScriptApp.deleteTrigger(triggers[i]);
      }
    }
  }
  syncAllRowsBatched();
}

/**
 * Manual/Resumable Trigger. Syncs ALL rows in batches safely.
 */
function syncAllRowsBatched() {
  var startedAt = new Date().toISOString();
  withScriptLock_('syncAllRowsBatched', function () {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName(SOURCE_SHEET_NAME);

    if (!sheet) {
      ss.toast('Sheet "' + SOURCE_SHEET_NAME + '" not found.', 'Error');
      recordSyncRun_('syncAllRowsBatched', 'error', startedAt, { errorMessage: 'Source sheet not found: ' + SOURCE_SHEET_NAME });
      return;
    }

    var lastRow = sheet.getLastRow();
    if (lastRow < 2) {
      ss.toast('No data to download.', 'CRM Sync');
      recordSyncRun_('syncAllRowsBatched', 'ok', startedAt, { processedCount: 0 });
      return;
    }

    var scriptProps = PropertiesService.getScriptProperties();
    var savedRow = scriptProps.getProperty('SYNC_START_ROW');
    var startRow = savedRow ? parseInt(savedRow, 10) : 2;

    if (startRow === 2) {
      ss.toast('Starting full sync.', 'CRM Sync');
    } else {
      ss.toast('Resume sync from line ' + startRow + '...', 'CRM Sync');
    }

    warmUpCourseCache();

    var failedBatches = 0;
    var MAX_CONSECUTIVE_FAILURES = 3;
    var totalProcessed = 0;
    var totalSkipped = 0;
    var createdMap = {};

    for (var r = startRow; r <= lastRow; r += BATCH_SIZE) {
      if (Date.now() - START_TIME > MAX_EXECUTION_TIME) {
        scriptProps.setProperty('SYNC_START_ROW', r.toString());

        ScriptApp.newTrigger('resumeSyncAllRowsBatched')
          .timeBased()
          .after(60 * 1000) // Resume in 1 minute
          .create();

        recordSyncRun_('syncAllRowsBatched', 'ok', startedAt, {
          processedCount: totalProcessed,
          skippedCount: totalSkipped,
          createdCourses: Object.keys(createdMap),
          details: { pausedAtRow: r, lastRow: lastRow }
        });
        ss.toast('Pause on line ' + r + ' — will continue in 1 min', 'CRM Sync Pause');
        return;
      }

      var endRow = Math.min(r + BATCH_SIZE - 1, lastRow);
      try {
        var batchStats = syncRowsRange(sheet, r, endRow);
        totalProcessed += batchStats.processedCount;
        totalSkipped += batchStats.skippedCount;
        for (var ci = 0; ci < batchStats.createdCourses.length; ci++) {
          createdMap[batchStats.createdCourses[ci]] = true;
        }
        ss.toast('Lines ' + r + ' – ' + endRow + ' of ' + lastRow, 'CRM Sync');
        failedBatches = 0;
        Utilities.sleep(500);
      } catch (err) {
        failedBatches++;
        log_('Error syncing batch ' + r + '-' + endRow + ': ' + err, 'ERROR');
        ss.toast('Error on line ' + r + ': ' + String(err).substring(0, 80), 'CRM Sync Error');

        if (failedBatches >= MAX_CONSECUTIVE_FAILURES) {
          scriptProps.setProperty('SYNC_START_ROW', r.toString());
          ScriptApp.newTrigger('resumeSyncAllRowsBatched')
            .timeBased()
            .after(2 * 60 * 1000)
            .create();
          recordSyncRun_('syncAllRowsBatched', 'error', startedAt, {
            processedCount: totalProcessed,
            skippedCount: totalSkipped,
            createdCourses: Object.keys(createdMap),
            errorMessage: 'Paused after 3 consecutive errors at row ' + r + ': ' + String(err)
          });
          ss.toast('Too many errors. Pausing at line ' + r + ', will retry in 2 min.', 'CRM Sync Error');
          return;
        }
      }
    }

    scriptProps.deleteProperty('SYNC_START_ROW');
    var allCreated = Object.keys(createdMap);
    recordSyncRun_('syncAllRowsBatched', allCreated.length > 0 ? 'warn' : 'ok', startedAt, {
      processedCount: totalProcessed,
      skippedCount: totalSkipped,
      createdCourses: allCreated,
      details: { startRow: startRow, lastRow: lastRow }
    });
    ss.toast('Finished! All ' + lastRow + ' rows synced.', 'CRM Sync ✅');
  }, { toastOnSkip: true });
}

/**
 * Core Logic: Syncs a range of rows using Batch Upserts with dynamic headers.
 * Returns { processedCount, skippedCount, enrollmentsCount, createdCourses }.
 */
function syncRowsRange(sheet, startRow, endRow) {
  var emptyStats = { processedCount: 0, skippedCount: 0, enrollmentsCount: 0, createdCourses: [] };
  if (startRow > endRow) return emptyStats;
  
  var numRows = endRow - startRow + 1;
  var numCols = sheet.getLastColumn();
  if (numCols < 3) return emptyStats;

  var rangeValues = sheet.getRange(startRow, 1, numRows, numCols).getValues();
  var headers = sheet.getRange(1, 1, 1, numCols).getValues()[0].map(String);
  var headerMap = getSourceHeaderMap_(headers);

  var studentsToUpsert = [];
  var rowMap = [];
  var skippedCount = 0;

  for (var i = 0; i < rangeValues.length; i++) {
    var rowData = rangeValues[i];
    var eMail = getRowEmail_(rowData, headerMap);
    if (!eMail) {
      skippedCount++;
      continue;
    }

    var fName = headerMap.firstName !== -1 ? String(rowData[headerMap.firstName] || "").trim() : "";
    var lName = headerMap.lastName !== -1 ? String(rowData[headerMap.lastName] || "").trim() : "";
    var rawPhone = headerMap.phone !== -1 ? rowData[headerMap.phone] : "";
    var rawAddress = headerMap.address !== -1 ? rowData[headerMap.address] : "";
    var rawEircode = headerMap.eircode !== -1 ? rowData[headerMap.eircode] : "";
    var rawDob = headerMap.dob !== -1 ? rowData[headerMap.dob] : "";
    var rawTimestamp = headerMap.timestamp !== -1 ? rowData[headerMap.timestamp] : "";

    studentsToUpsert.push({
      first_name: fName,
      last_name: lName,
      phone: normalizePhone(rawPhone),
      email: eMail, 
      address: rawAddress || "",
      eircode: rawEircode || "",
      dob: formatDate(rawDob),
      last_synced_at: new Date().toISOString(),
      created_at: formatIsoDateTime(rawTimestamp)
    });
    
    rowMap.push({ 
      key: fName.toLowerCase() + "|" + lName.toLowerCase() + "|" + eMail, 
      rowData: rowData,
      rawTimestamp: rawTimestamp
    });
  }

  if (studentsToUpsert.length === 0) {
    return { processedCount: 0, skippedCount: skippedCount, enrollmentsCount: 0, createdCourses: [] };
  }

  resubscribeReRegisteredEmails_(rowMap);

  // Deduplicate within the batch before sending to Supabase
  var uniqueStudents = [];
  var seenKeys = {};
  for (var k = 0; k < studentsToUpsert.length; k++) {
    var s = studentsToUpsert[k];
    var key = s.first_name.toLowerCase() + "|" + s.last_name.toLowerCase() + "|" + s.email;
    if (!seenKeys[key]) {
      uniqueStudents.push(s);
      seenKeys[key] = true;
    }
  }

  // Get list of emails in this batch to fetch existing records
  var batchEmails = uniqueStudents.map(function(s) { return s.email; });
  var existingStudents = [];
  if (batchEmails.length > 0) {
    var queryParams = 'select=id,first_name,last_name,email,phone,address,eircode,dob&email=in.' + pgrstInList_(batchEmails);
    var fetchedStudents = _fetch('students?' + queryParams, 'get');
    if (fetchedStudents === null) {
      throw new Error('Failed to fetch existing students for rows ' + startRow + '-' + endRow + '.');
    }
    existingStudents = fetchedStudents;
  }

  var existingByEmail = {};
  for (var j = 0; j < existingStudents.length; j++) {
    var ext = existingStudents[j];
    var emailKey = String(ext.email || "").trim().toLowerCase();
    if (!existingByEmail[emailKey]) existingByEmail[emailKey] = [];
    existingByEmail[emailKey].push(ext);
  }

  var keyToIdMap = {};
  var studentsToInsert = [];

  for (var k = 0; k < uniqueStudents.length; k++) {
    var s = uniqueStudents[k];
    var matches = existingByEmail[s.email] || [];
    var matchedStudent = null;
    
    for (var m = 0; m < matches.length; m++) {
      var ext = matches[m];
      if (areNamesSimilar_(s.first_name, s.last_name, ext.first_name, ext.last_name)) {
        matchedStudent = ext;
        break;
      }
    }
    
    var compositeKey = s.first_name.toLowerCase() + "|" + s.last_name.toLowerCase() + "|" + s.email;
    
    if (matchedStudent) {
      var patchPayload = {};
      if (!matchedStudent.first_name && s.first_name) patchPayload.first_name = s.first_name;
      if (!matchedStudent.last_name && s.last_name) patchPayload.last_name = s.last_name;
      if ((!matchedStudent.phone || String(matchedStudent.phone).trim() === '' || matchedStudent.phone === '+0000000') && s.phone) patchPayload.phone = s.phone;
      if (!matchedStudent.address && s.address) patchPayload.address = s.address;
      if (!matchedStudent.eircode && s.eircode) patchPayload.eircode = s.eircode;
      if (!matchedStudent.dob && s.dob) patchPayload.dob = s.dob;
      
      if (Object.keys(patchPayload).length > 0) {
        patchPayload.last_synced_at = new Date().toISOString();
        var patchRes = _fetch('students?id=eq.' + matchedStudent.id, 'patch', patchPayload);
        if (patchRes === null) {
          log_('Failed to patch existing student ' + matchedStudent.id + ' (' + matchedStudent.email + ')', 'ERROR');
          throw new Error('Failed to patch student record for ' + matchedStudent.email + '.');
        }
        for (var f in patchPayload) matchedStudent[f] = patchPayload[f];
      }
      
      keyToIdMap[compositeKey] = matchedStudent.id;
    } else {
      studentsToInsert.push(s);
    }
  }

  if (studentsToInsert.length > 0) {
    var upsertedStudents = _fetch('students?on_conflict=first_name,last_name,email', 'post', studentsToInsert, { 
      'Prefer': 'resolution=merge-duplicates,return=representation' 
    });
    if (!upsertedStudents) throw new Error("Failed to insert/upsert new students.");
    
    for (var k = 0; k < upsertedStudents.length; k++) {
      var s = upsertedStudents[k];
      var compositeKey = String(s.first_name || "").toLowerCase() + "|" + String(s.last_name || "").toLowerCase() + "|" + String(s.email || "").toLowerCase();
      keyToIdMap[compositeKey] = s.id;
    }
  }

  // Build Enrollments: one per language ticked. A student can queue in several languages of a
  // course at once, each enrollment with the date of the answer that asked for it; a language
  // they already have an active (not withdrawn/rejected) enrollment in is left as it is, and a
  // course they are already invited to or further along in gets nothing new.
  var batchStudentIds = {};
  for (var k in keyToIdMap) {
    if (keyToIdMap[k]) batchStudentIds[keyToIdMap[k]] = true;
  }
  batchStudentIds = Object.keys(batchStudentIds);

  var activeEnrollment = {}; // "studentId_courseId" → { movedOn: invited or further, variants: [...] }
  if (batchStudentIds.length > 0) {
    var enrData = _fetch('enrollments?select=student_id,course_id,status,course_variant&student_id=in.' + pgrstInList_(batchStudentIds), 'get');
    if (enrData === null) {
      throw new Error('Failed to fetch existing enrollments for rows ' + startRow + '-' + endRow + '.');
    }
    for (var eIdx = 0; eIdx < enrData.length; eIdx++) {
      var enr = enrData[eIdx];
      if (enr.status === 'withdrawn' || enr.status === 'rejected') continue;
      var activeKey = enr.student_id + "_" + enr.course_id;
      var active = activeEnrollment[activeKey] || (activeEnrollment[activeKey] = { movedOn: false, variants: [] });
      if (enr.status !== 'requested') active.movedOn = true;
      active.variants.push(enr.course_variant);
    }
  }

  var enrollmentsToUpsert = [];
  var enrollmentKeys = {};
  var createdCoursesMap = {};

  for (var m = 0; m < rowMap.length; m++) {
    var mapItem = rowMap[m];
    var sId = keyToIdMap[mapItem.key];
    if (!sId) continue;

    var rowTimestampIso = formatIsoDateTime(mapItem.rawTimestamp);

    for (var cIdx = 0; cIdx < headerMap.courseIndices.length; cIdx++) {
      var col = headerMap.courseIndices[cIdx];
      var courseName = headers[col];
      var strVal = String(mapItem.rowData[col] || '').trim();
      if (!strVal || strVal.indexOf('@') !== -1) continue; // empty, or an email typed into a course column

      var cId = getCourseId(courseName, createdCoursesMap);
      if (!cId) continue;
      var activeInCourse = activeEnrollment[sId + "_" + cId];
      if (activeInCourse && activeInCourse.movedOn) {
        Logger.log('Student ' + sId + ' is already invited or further along in course ' + cId + ', skipping.');
        continue;
      }
      var queuedLanguages = {};
      if (activeInCourse) {
        for (var a = 0; a < activeInCourse.variants.length; a++) {
          queuedLanguages[cleanVariant_(courseName, activeInCourse.variants[a]).toLowerCase()] = true;
        }
      }

      var variants = strVal.split(',');
      for (var v = 0; v < variants.length; v++) {
        var varText = variants[v].trim();
        if (!varText) continue;
        var cleanedVariant = cleanVariant_(courseName, varText);
        if (queuedLanguages[cleanedVariant.toLowerCase()]) continue;
        var uniqueKey = sId + "_" + cId + "_" + cleanedVariant;
        if (!enrollmentKeys[uniqueKey]) {
          enrollmentsToUpsert.push({
            student_id: sId,
            course_id: cId,
            course_variant: cleanedVariant,
            status: 'requested',
            created_at: rowTimestampIso
          });
          enrollmentKeys[uniqueKey] = true;
        }
      }
    }
  }

  // Upsert Enrollments (ignores duplicates to keep existing statuses intact)
  if (enrollmentsToUpsert.length > 0) {
    var enrUpsertRes = _fetch('enrollments?on_conflict=student_id,course_id,course_variant', 'post', enrollmentsToUpsert, { 
      'Prefer': 'resolution=ignore-duplicates' 
    });
    if (enrUpsertRes === null) {
      log_('Failed to upsert ' + enrollmentsToUpsert.length + ' enrollment(s) for rows ' + startRow + '-' + endRow, 'ERROR');
      throw new Error('Failed to upsert enrollments for rows ' + startRow + '-' + endRow + '.');
    }
  }

  return {
    processedCount: rowMap.length,
    skippedCount: skippedCount,
    enrollmentsCount: enrollmentsToUpsert.length,
    createdCourses: Object.keys(createdCoursesMap)
  };
}

/**
 * Unsubscribe list (migration 62): an email that registers again through
 * the Google Form gets emails turned back on. Only a form submission made
 * AFTER the opt-out counts, so re-syncing old rows never undoes an unsubscribe.
 */
function resubscribeReRegisteredEmails_(rowMap) {
  var latestByEmail = {};
  for (var i = 0; i < rowMap.length; i++) {
    var raw = rowMap[i].rawTimestamp;
    if (!raw || String(raw).trim() === "") continue; // no timestamp → can't tell if it's a new registration
    var email = rowMap[i].key.split("|").pop();
    var ts = formatIsoDateTime(raw);
    if (!latestByEmail[email] || ts > latestByEmail[email]) latestByEmail[email] = ts;
  }

  var emails = Object.keys(latestByEmail);
  if (emails.length === 0) return;

  var optOuts = _fetch('email_opt_outs?select=email,opted_out_at&email=in.' + pgrstInList_(emails), 'get');
  if (!optOuts || !optOuts.length) return; // nobody unsubscribed (or migration 62 not applied yet)

  for (var j = 0; j < optOuts.length; j++) {
    var optOut = optOuts[j];
    var submittedAt = latestByEmail[optOut.email];
    if (!submittedAt || new Date(submittedAt).getTime() <= new Date(optOut.opted_out_at).getTime()) continue;
    var delRes = _fetch('email_opt_outs?email=eq.' + encodeURIComponent(optOut.email) + '&opted_out_at=lt.' + encodeURIComponent(submittedAt), 'delete');
    if (delRes === null) {
      log_('Failed to remove email_opt_outs entry for ' + optOut.email, 'ERROR');
    } else {
      log_('Re-registered via Google Form, emails turned back on for ' + optOut.email, 'INFO');
    }
  }
}

// ==========================================
// API HELPERS (with retry & resilience)
// ==========================================

/**
 * Best-effort write to public.sync_runs (migration 107) for CRM observability.
 * Never throws so missing migration 107 or transient issues never break sync.
 */
function recordSyncRun_(jobName, status, startedAt, metrics) {
  try {
    var m = metrics || {};
    var payload = {
      job_name: jobName,
      status: status || 'ok',
      started_at: startedAt || new Date().toISOString(),
      finished_at: new Date().toISOString(),
      processed_count: m.processedCount || 0,
      skipped_count: m.skippedCount || 0,
      error_message: m.errorMessage ? String(m.errorMessage).substring(0, 1000) : null,
      created_courses: Array.isArray(m.createdCourses) ? m.createdCourses : [],
      details: m.details || {}
    };
    _fetch('sync_runs', 'post', payload, { 'Prefer': 'return=minimal' });
  } catch (ignore) {}
}

/**
 * Sends a throttled warning email to ALERT_EMAIL (if configured) for notable events
 * such as auto-creating a course from a renamed Google Form header.
 */
function sendWarnAlert_(tag, message) {
  try {
    var props = PropertiesService.getScriptProperties();
    var alertEmail = (props.getProperty('ALERT_EMAIL') || '').trim();
    if (!alertEmail) return;
    var key = 'LAST_WARN_ALERT_' + String(tag || 'GEN').replace(/[^A-Z0-9_]/gi, '_').toUpperCase();
    var nowMs = Date.now();
    var lastRaw = props.getProperty(key);
    var lastMs = lastRaw ? parseInt(lastRaw, 10) : 0;
    if (lastMs && !isNaN(lastMs) && (nowMs - lastMs) < 30 * 60 * 1000) return;
    props.setProperty(key, String(nowMs));
    var ssName = '';
    try { ssName = SpreadsheetApp.getActiveSpreadsheet().getName(); } catch (ignore) {}
    MailApp.sendEmail({
      to: alertEmail,
      subject: '[CRM Sync NOTICE: ' + tag + ']' + (ssName ? ' ' + ssName : ''),
      body: message + '\n\n(Generated at ' + new Date().toISOString() + '. Further notices for this category are throttled for 30 minutes.)'
    });
  } catch (ignore) {}
}

/**
 * Builds a URL-encoded PostgREST in.(...) list. Every value is double-quoted,
 * so a comma, parenthesis or quote typed into a form field can't break the filter.
 */
function pgrstInList_(values) {
  return '(' + values.map(function(v) {
    return encodeURIComponent('"' + String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"');
  }).join(',') + ')';
}

/**
 * Fetches every row of a table, 1000 at a time. Ordered by orderBy (defaults to id)
 * so pages never overlap or skip rows. Returns null if any page fails, never a partial list.
 */
function _fetchAll(endpoint, selectQuery, orderBy) {
  var orderCol = orderBy || 'id';
  var allData = [];
  var limit = 1000;
  for (var offset = 0; ; offset += limit) {
    var res = _fetch(endpoint + '?' + selectQuery + '&order=' + encodeURIComponent(orderCol), 'get', null, {
      'Range-Unit': 'items',
      'Range': offset + '-' + (offset + limit - 1)
    });
    if (!Array.isArray(res)) return null;
    allData = allData.concat(res);
    if (res.length < limit) return allData;
  }
}

/**
 * Aggressively normalizes a course name to prevent duplicates.
 */
function normalizeCourseName_(raw) {
  if (!raw) return '';
  return String(raw)
    .replace(/[\s\u00A0\u200B\u200C\u200D\uFEFF\r\n\t]+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim();
}

/**
 * Normalizes course variant to match CRM frontend cleanVariant logic.
 * E.g. "SNA (English)" -> "English", "" / null -> "English", "ECDL Ukrainian" -> "Ukrainian"
 */
// Same rules as cleanVariant in frontend/src/lib/types.ts (keep the two in step)
function cleanVariant_(courseName, variant) {
  if (!variant || !String(variant).trim()) return 'English';
  var v = String(variant).trim();
  // Extract text inside parentheses
  var match = v.match(/\((.*?)\)/);
  if (match && match[1].trim()) {
    v = match[1].trim();
  } else {
    // Remove course name from beginning
    var lowerV = v.toLowerCase();
    var lowerName = (courseName || '').toLowerCase();
    if (lowerName && lowerV.indexOf(lowerName) === 0) {
      var stripped = v.substring(courseName.length).trim();
      stripped = stripped.replace(/^[-()_:]+|[-()_:]+$/g, '').trim();
      if (stripped) {
        v = stripped;
      }
    }
  }
  return v.charAt(0).toUpperCase() + v.slice(1).toLowerCase();
}

function warmUpCourseCache() {
  COURSE_CACHE = {};
  COURSE_META_CACHE = {};
  var allCourses = _fetchAll('courses', 'select=id,name,archived_at');
  if (allCourses === null) {
    // Pre-migration 100 fallback (archived_at column not yet present)
    allCourses = _fetchAll('courses', 'select=id,name');
  }
  if (allCourses) {
    for (var i = 0; i < allCourses.length; i++) {
      var c = allCourses[i];
      var norm = normalizeCourseName_(c.name);
      if (!norm) continue;
      var lower = norm.toLowerCase();
      var existing = COURSE_META_CACHE[lower];
      // Active courses always take precedence over archived ones with the same normalized name
      if (!existing || (existing.archived_at && !c.archived_at)) {
        COURSE_CACHE[norm] = c.id;
        COURSE_META_CACHE[lower] = { id: c.id, name: c.name, archived_at: c.archived_at || null };
      }
    }
  }
}

/**
 * Gets a course ID by name (matching active courses case-insensitively first),
 * warning if matching an archived course, and alerting if auto-creating a new course.
 */
function getCourseId(name, createdCoursesOut) {
  var normalized = normalizeCourseName_(name);
  // Re-check after whitespace cleanup so an odd "First Name" header never becomes a course.
  if (isNonCourseHeader_(normalized)) return null;
  var lower = normalized.toLowerCase();

  var cachedMeta = COURSE_META_CACHE[lower];
  if (cachedMeta) {
    if (cachedMeta.archived_at) {
      log_('Form column "' + normalized + '" matched ARCHIVED course "' + cachedMeta.name + '" (id: ' + cachedMeta.id + '). Update the Google Form or restore the course.', 'WARN');
      sendWarnAlert_('ARCHIVED COURSE', 'Google Form column "' + normalized + '" matched archived course "' + cachedMeta.name + '". Check if the form still lists an archived course.');
    }
    return cachedMeta.id;
  }
  if (COURSE_CACHE[normalized]) return COURSE_CACHE[normalized];
  
  var res = _fetch('courses?select=id,name,archived_at&name=eq.' + encodeURIComponent(normalized), 'get');
  if (res === null) {
    // Fallback if archived_at column doesn't exist
    res = _fetch('courses?select=id,name&name=eq.' + encodeURIComponent(normalized), 'get');
  }
  if (res && res.length > 0) {
    var exact = res.filter(function (c) { return !c.archived_at; })[0] || res[0];
    COURSE_CACHE[normalized] = exact.id;
    COURSE_META_CACHE[lower] = { id: exact.id, name: exact.name, archived_at: exact.archived_at || null };
    return exact.id;
  }
  
  if (res === null) {
    Logger.log('ERROR: API failed looking up course "' + normalized + '". Refusing to create to prevent duplicates.');
    return null;
  }
  
  var fuzzyRes = _fetch('courses?select=id,name,archived_at&name=ilike.' + encodeURIComponent(normalized), 'get');
  if (fuzzyRes === null) {
    fuzzyRes = _fetch('courses?select=id,name&name=ilike.' + encodeURIComponent(normalized), 'get');
  }
  if (fuzzyRes && fuzzyRes.length > 0) {
    var matched = fuzzyRes.filter(function (c) { return !c.archived_at; })[0] || fuzzyRes[0];
    COURSE_CACHE[normalized] = matched.id;
    COURSE_META_CACHE[lower] = { id: matched.id, name: matched.name, archived_at: matched.archived_at || null };
    Logger.log('Fuzzy-matched course "' + normalized + '" → existing "' + matched.name + '" (id: ' + matched.id + ')');
    return matched.id;
  }
  
  if (fuzzyRes === null) {
    Logger.log('ERROR: API failed on ilike lookup for course "' + normalized + '". Refusing to create to prevent duplicates.');
    return null;
  }
  
  log_('Creating NEW course from Google Form header: "' + normalized + '" (no existing match found)', 'WARN');
  var newCourse = _fetch('courses', 'post', { name: normalized }, { 'Prefer': 'return=representation' });
  var id = newCourse && newCourse.length > 0 ? newCourse[0].id : null;
  if (id) {
    COURSE_CACHE[normalized] = id;
    COURSE_META_CACHE[lower] = { id: id, name: normalized, archived_at: null };
    if (createdCoursesOut) createdCoursesOut[normalized] = true;
    sendWarnAlert_(
      'NEW COURSE CREATED',
      'CRM Sync auto-created a new course from a Google Form header:\n\n  "' + normalized + '"\n\n' +
      'If someone renamed a Google Form question, merge or rename this course in the CRM Courses tab.'
    );
  }
  return id;
}

/**
 * Core HTTP helper with exponential backoff retry (retries 429, 5xx, and network errors).
 */
function _fetch(endpoint, method, payload, extraHeaders) {
  var config = getConfig_();
  var url = config.url + '/rest/v1/' + endpoint;
  var headers = {
    'apikey': config.key,
    'Content-Type': 'application/json'
  };
  // New sb_secret_ keys authenticate via apikey only; legacy JWT service_role keys also send Bearer
  if (config.key.indexOf('sb_secret_') !== 0) {
    headers['Authorization'] = 'Bearer ' + config.key;
  }
  
  if (extraHeaders) {
    for (var k in extraHeaders) headers[k] = extraHeaders[k];
  }
  
  var options = {
    'method' : method,
    'headers': headers,
    'muteHttpExceptions': true
  };
  
  if (payload) options.payload = JSON.stringify(payload);

  var lastError = null;
  
  for (var attempt = 0; attempt < MAX_RETRIES; attempt++) {
    var retryDelayMs = RETRY_BASE_DELAY_MS * Math.pow(2, attempt);
    try {
      var response = UrlFetchApp.fetch(url, options);
      var code = response.getResponseCode();
      var content = response.getContentText();
      
      if (code >= 200 && code < 300) {
        if (!content || String(content).trim() === '') return { success: true };
        try {
          return JSON.parse(content);
        } catch (parseErr) {
          return { success: true, raw: content };
        }
      }
      
      if (code >= 400 && code < 500 && code !== 429) {
        Logger.log("Supabase Client Error [" + method.toUpperCase() + " " + endpoint + "] (" + code + "): " + content);
        return null;
      }

      if (code === 429) {
        var respHeaders = response.getHeaders ? response.getHeaders() : {};
        var retryAfter = respHeaders['Retry-After'] || respHeaders['retry-after'];
        var retryAfterSec = retryAfter ? parseInt(retryAfter, 10) : NaN;
        if (!isNaN(retryAfterSec) && retryAfterSec > 0) {
          retryDelayMs = Math.min(retryAfterSec * 1000, 10000);
        }
      }
      
      lastError = "HTTP " + code + ": " + content;
      Logger.log("Supabase Retryable Error (attempt " + (attempt + 1) + "/" + MAX_RETRIES + ") [" + method.toUpperCase() + " " + endpoint + "] (" + code + "): " + content.substring(0, 200));
      
    } catch (networkErr) {
      lastError = String(networkErr);
      Logger.log("Network Error (attempt " + (attempt + 1) + "/" + MAX_RETRIES + ") [" + method.toUpperCase() + " " + endpoint + "]: " + lastError.substring(0, 200));
    }
    
    if (attempt < MAX_RETRIES - 1) {
      Utilities.sleep(retryDelayMs);
    }
  }
  
  Logger.log("All " + MAX_RETRIES + " retries exhausted for [" + method.toUpperCase() + " " + endpoint + "]. Last error: " + lastError);
  return null;
}

// ==========================================
// DATA FORMATTERS (Robust Date & Phone Parsers)
// ==========================================

/**
 * Formats Date of Birth (DOB) safely as 'yyyy-MM-dd' for Supabase.
 * Corrects 2-digit birth years (e.g. 75 -> 1975, 94 -> 1994, 36 -> 1936, 02 -> 2002).
 */
function formatDate(dateObj) {
  if (!dateObj || String(dateObj).trim() === "") return null;
  
  if (dateObj instanceof Date) {
    if (isNaN(dateObj.getTime())) return null;
    return Utilities.formatDate(dateObj, Session.getScriptTimeZone(), "yyyy-MM-dd");
  }

  var str = String(dateObj).trim();
  
  // Check ISO format YYYY-MM-DD
  var isoMatch = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) return isoMatch[1] + "-" + isoMatch[2] + "-" + isoMatch[3];

  // Check DD/MM/YYYY or DD.MM.YYYY or DD-MM-YYYY
  var dmyMatch = str.match(/^(\d{1,2})[\/\.-](\d{1,2})[\/\.-](\d{2,4})/);
  if (dmyMatch) {
    var day = parseInt(dmyMatch[1], 10);
    var month = parseInt(dmyMatch[2], 10);
    var year = parseInt(dmyMatch[3], 10);

    // If 2-digit birth year: 00..currentTwoDigitYear -> 2000..currentYear; above -> 19xx
    if (year < 100) {
      var currentTwoDigitYear = new Date().getFullYear() % 100;
      year = (year > currentTwoDigitYear) ? 1900 + year : 2000 + year;
    }

    var mStr = month < 10 ? "0" + month : "" + month;
    var dStr = day < 10 ? "0" + day : "" + day;
    return year + "-" + mStr + "-" + dStr;
  }

  try {
    var d = new Date(str);
    if (!isNaN(d.getTime())) {
      return Utilities.formatDate(d, Session.getScriptTimeZone(), "yyyy-MM-dd");
    }
  } catch (e) {}

  return null;
}

/**
 * Converts Google Sheets Timestamp to ISO String for Supabase.
 * Handles Date instances and European/Irish DD/MM/YYYY HH:mm:ss strings accurately.
 */
function formatIsoDateTime(dateObj) {
  if (!dateObj || String(dateObj).trim() === "") return new Date().toISOString();
  
  if (dateObj instanceof Date) {
    if (!isNaN(dateObj.getTime())) return dateObj.toISOString();
    return new Date().toISOString();
  }

  var str = String(dateObj).trim();

  // Check if string is DD/MM/YYYY HH:mm:ss
  var dmyMatch = str.match(/^(\d{1,2})[\/\.-](\d{1,2})[\/\.-](\d{2,4})(?:\s+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/);
  if (dmyMatch) {
    var day = parseInt(dmyMatch[1], 10);
    var month = parseInt(dmyMatch[2], 10) - 1; // 0-based
    var year = parseInt(dmyMatch[3], 10);
    if (year < 100) year += 2000;

    var hours = dmyMatch[4] ? parseInt(dmyMatch[4], 10) : 0;
    var minutes = dmyMatch[5] ? parseInt(dmyMatch[5], 10) : 0;
    var seconds = dmyMatch[6] ? parseInt(dmyMatch[6], 10) : 0;

    var parsedDate = new Date(year, month, day, hours, minutes, seconds);
    if (!isNaN(parsedDate.getTime())) return parsedDate.toISOString();
  }

  try {
    var d = new Date(str);
    if (!isNaN(d.getTime())) return d.toISOString();
  } catch (e) {}
  
  return new Date().toISOString();
}

// Same rules as normalizePhone in frontend/src/lib/contactUtils.ts: keep the two in step,
// or a number typed in the CRM and the same number from the form are stored differently.
function normalizePhone(phone) {
  if (!phone) return "";
  var cleaned = String(phone).replace(/[^\d+]/g, '');
  if (!cleaned) return "";

  if (cleaned.startsWith('+')) return cleaned;
  if (cleaned.startsWith('00')) return '+' + cleaned.substring(2);

  if (cleaned.startsWith('353')) return '+' + cleaned;
  if (cleaned.startsWith('380')) return '+' + cleaned;
  if (cleaned.startsWith('44')) return '+' + cleaned;

  if (cleaned.startsWith('8') && cleaned.length === 9) return '+353' + cleaned;
  if (cleaned.startsWith('08')) return '+353' + cleaned.substring(1);
  if (cleaned.startsWith('07') && cleaned.length === 11) return '+44' + cleaned.substring(1);

  var uaCodes = ['050', '066', '095', '099', '067', '068', '096', '097', '098', '063', '073', '093', '091', '092', '094'];
  for (var i = 0; i < uaCodes.length; i++) {
    if (cleaned.startsWith(uaCodes[i]) && cleaned.length === 10) {
      return '+38' + cleaned;
    }
  }

  if (cleaned.startsWith('0')) return '+353' + cleaned.substring(1);
  if (cleaned.length >= 10) return '+' + cleaned;

  return cleaned;
}

// ==========================================
// MIRROR SYNC (SUPABASE → GOOGLE SHEETS)
// ==========================================

// One row per enrollment; students with no enrollments get one row too.
// This list is the single source of truth for column order, header, width and format.
// r = { s: student, e: enrollment ({} when none), flags: [...], unsubscribed: bool, session: {...}|null, nowMs: number, tz: spreadsheet time zone }
var MIRROR_COLUMNS = [
  { title: 'Course',                width: 200, value: function (r) { return r.e.course ? r.e.course.name : ''; } },
  { title: 'Variant',               width: 90,  center: true, value: function (r) { return r.e.course_variant || ''; } },
  { title: 'Status',                width: 110, center: true, value: function (r) { return statusLabel_(r.e.status); } },
  { title: 'Priority',              width: 70,  center: true, value: function (r) { return r.e.is_priority ? '⭐' : ''; } },
  { title: 'First Name',            width: 120, bold: true,   value: function (r) { return r.s.first_name || ''; } },
  { title: 'Last Name',             width: 130, bold: true,   value: function (r) { return r.s.last_name || ''; } },
  { title: 'Email',                 width: 220, value: function (r) { return r.s.email || ''; } },
  { title: 'Unsubscribed',          width: 100, center: true, value: function (r) { return r.unsubscribed ? 'Yes' : ''; } },
  { title: 'Mobile',                width: 130, value: function (r) { return r.s.phone || ''; } },
  { title: 'Flags',                 width: 200, value: function (r) { return buildFlagsSummary_(r.flags); } },
  { title: 'Notes',                 width: 220, value: function (r) { return r.e.notes || ''; } },
  { title: 'Course Date',           width: 105, date: true, value: function (r) { return toSheetDate_(r.e.invited_date, r.tz); } },
  { title: 'Invited Dates',         width: 170, value: function (r) { return formatInvitedDates_(r.e.invited_dates); } },
  { title: 'Invite Expiry',         width: 130, center: true, value: function (r) { return formatInviteExpiry_(r.e, r.nowMs); } },
  { title: 'Confirmed',             width: 105, date: true, value: function (r) { return toSheetDate_(r.e.confirmed_date, r.tz); } },
  { title: 'Session Time & Venue',  width: 220, value: function (r) { return formatSessionVenue_(r.session); } },
  { title: 'Completed',             width: 105, date: true, value: function (r) { return toSheetDate_(r.e.completed_date, r.tz); } },
  { title: 'Completion Request',    width: 125, center: true, value: function (r) { return formatCompletionRequest_(r.e.completion_request_status); } },
  { title: 'Excluded from Reports', width: 120, center: true, value: function (r) { return r.e.exclude_from_reports ? 'Yes' : ''; } },
  { title: 'Registered',            width: 105, date: true, value: function (r) { return toSheetDate_(r.e.created_at || r.s.created_at, r.tz); } },
  { title: 'DOB',                   width: 100, date: true, value: function (r) { return toSheetDate_(r.s.dob, r.tz); } },
  { title: 'Address',               width: 220, value: function (r) { return r.s.address || ''; } },
  { title: 'Eircode',               width: 90,  center: true, value: function (r) { return r.s.eircode || ''; } },
  { title: 'Enrollment ID',         width: 60,  hidden: true, value: function (r) { return r.e.id || ''; } },
  { title: 'Student ID',            width: 60,  hidden: true, value: function (r) { return r.s.id || r.e.student_id || ''; } }
];

// Board order, used to sort rows inside a course. [background, text colour]
var STATUS_STYLES_ = {
  Requested: ['#eeeeee', '#424242'],
  Invited:   ['#fff9c4', '#f57f17'],
  Confirmed: ['#c8e6c9', '#1b5e20'],
  Completed: ['#bbdefb', '#0d47a1'],
  Withdrawn: ['#ffcdd2', '#b71c1c'],
  Rejected:  ['#f8bbd0', '#880e4f']
};
var STATUS_ORDER_ = Object.keys(STATUS_STYLES_);
var NO_ENROLLMENT_LABEL_ = 'No enrollments';

function statusLabel_(status) {
  if (!status) return NO_ENROLLMENT_LABEL_;
  return status.charAt(0).toUpperCase() + status.slice(1);
}

function formatInvitedDates_(dates) {
  if (!Array.isArray(dates) || !dates.length) return '';
  return dates.map(function (d) {
    var parts = String(d || '').split('-');
    return parts.length === 3 ? (parts[2] + '/' + parts[1] + '/' + parts[0]) : String(d || '');
  }).filter(Boolean).join(', ');
}

function formatCompletionRequest_(status) {
  if (!status || status === 'none') return '';
  return status.charAt(0).toUpperCase() + status.slice(1);
}

function formatInviteExpiry_(e, nowMs) {
  if (!e || e.status !== 'invited' || !e.invited_at) return '';
  var invitedMs = Date.parse(e.invited_at);
  if (isNaN(invitedMs)) return '';
  var limitDays = (e.response_days != null && Number(e.response_days) > 0) ? Number(e.response_days) : 7;
  var deadlineMs = invitedMs + limitDays * 24 * 60 * 60 * 1000;
  var diffMs = deadlineMs - nowMs;
  if (diffMs <= 0) {
    var overdueDays = Math.max(1, Math.floor(Math.abs(diffMs) / (24 * 60 * 60 * 1000)));
    return 'Expired (' + overdueDays + 'd ago)';
  }
  var hoursLeft = Math.ceil(diffMs / (60 * 60 * 1000));
  if (hoursLeft <= 48) return 'Due in ' + hoursLeft + 'h';
  var daysLeft = Math.ceil(diffMs / (24 * 60 * 60 * 1000));
  return daysLeft + 'd left';
}

function formatSessionVenue_(session) {
  if (!session) return '';
  var parts = [];
  var st = session.start_time ? String(session.start_time).slice(0, 5) : '';
  var en = session.end_time ? String(session.end_time).slice(0, 5) : '';
  if (st && en) parts.push(st + '–' + en);
  else if (st) parts.push(st);
  if (session.location) parts.push(String(session.location).trim());
  if (Array.isArray(session.days) && session.days.length > 1) {
    parts.push(session.days.length + ' days');
  }
  return parts.join(' · ');
}

/**
 * Supabase date ('2026-09-25') or timestamp → Sheets date serial number.
 * A real date (not text) sorts and filters correctly and never shifts a day between time zones.
 */
function toSheetDate_(val, tz) {
  if (!val) return '';
  var ymd = String(val);
  if (ymd.length !== 10) {
    var d = new Date(ymd);
    if (isNaN(d.getTime())) return '';
    ymd = Utilities.formatDate(d, tz, 'yyyy-MM-dd');
  }
  var p = ymd.split('-');
  return Date.UTC(+p[0], +p[1] - 1, +p[2]) / 86400000 + 25569; // 25569 = serial of 1970-01-01
}

function buildFlagsSummary_(flags) {
  if (!flags || !flags.length) return '';
  return '⚠ ' + flags.map(function (f) {
    return (f.course ? f.course.name : 'Unknown') + (f.comment ? ' — ' + f.comment : '');
  }).join('; ');
}

/**
 * Rebuilds the CRM Mirror sheet from Supabase. Runs hourly and from the menu.
 * If any download fails, the sheet is left as it was.
 */
function syncFromSupabase() {
  var startedAt = new Date().toISOString();
  withScriptLock_('syncFromSupabase', function () {
    try {
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var sheet = ss.getSheetByName(MIRROR_SHEET_NAME) || ss.insertSheet(MIRROR_SHEET_NAME);
      ss.toast('Downloading data from Supabase...', 'CRM Mirror');

      var students = _fetchAll('students', 'select=id,first_name,last_name,email,phone,address,eircode,dob,created_at');
      var enrollments = students && _fetchAll('enrollments',
        'select=id,student_id,course_id,status,course_variant,is_priority,notes,invited_date,invited_dates,invited_at,response_days,confirmed_date,completed_date,completion_request_status,exclude_from_reports,created_at,course:courses(name)');
      var flags = enrollments && _fetchAll('student_flags', 'select=id,student_id,comment,course:courses(name)');
      if (!flags) {
        log_('CRM Mirror: download from Supabase failed, sheet left unchanged', 'ERROR');
        recordSyncRun_('syncFromSupabase', 'error', startedAt, { errorMessage: 'Failed to download students, enrollments, or flags from Supabase' });
        ss.toast('Could not download from Supabase. The sheet was left unchanged; details in SystemLogs.', 'CRM Mirror ❌');
        return;
      }

      // Optional enrichment tables (gracefully empty if older migrations haven't been run)
      var optOuts = _fetchAll('email_opt_outs', 'select=email', 'email') || [];
      var inviteDates = _fetchAll('invite_dates', 'select=course_id,invite_date,start_time,end_time,location,days') || [];

      var optOutSet = {};
      optOuts.forEach(function (o) {
        if (o && o.email) optOutSet[String(o.email).trim().toLowerCase()] = true;
      });
      var sessionByKey = {};
      inviteDates.forEach(function (s) {
        if (s && s.course_id && s.invite_date) {
          sessionByKey[s.course_id + '|' + String(s.invite_date).slice(0, 10)] = s;
        }
      });

      var tz = ss.getSpreadsheetTimeZone();
      var nowMs = Date.now();
      var studentById = {}, flagsByStudent = {}, enrolled = {};
      students.forEach(function (s) { studentById[s.id] = s; });
      flags.forEach(function (f) { (flagsByStudent[f.student_id] = flagsByStudent[f.student_id] || []).push(f); });

      // Course A→Z, then board order (Requested → … → Rejected), then newest first.
      enrollments.sort(function (a, b) {
        var an = a.course ? a.course.name : '', bn = b.course ? b.course.name : '';
        return an.localeCompare(bn) ||
          STATUS_ORDER_.indexOf(statusLabel_(a.status)) - STATUS_ORDER_.indexOf(statusLabel_(b.status)) ||
          String(b.created_at || '').localeCompare(String(a.created_at || ''));
      });

      var records = enrollments.map(function (e) {
        enrolled[e.student_id] = true;
        return { s: studentById[e.student_id] || {}, e: e };
      });
      students.forEach(function (s) {
        if (!enrolled[s.id]) records.push({ s: s, e: {} });
      });
      var rows = records.map(function (r) {
        r.flags = flagsByStudent[r.s.id || r.e.student_id];
        r.unsubscribed = Boolean(r.s.email && optOutSet[String(r.s.email).trim().toLowerCase()]);
        var sessDate = r.e.confirmed_date || r.e.invited_date || r.e.completed_date || '';
        r.session = (r.e.course_id && sessDate) ? (sessionByKey[r.e.course_id + '|' + String(sessDate).slice(0, 10)] || null) : null;
        r.nowMs = nowMs;
        r.tz = tz;
        return MIRROR_COLUMNS.map(function (col) { return col.value(r); });
      });

      writeMirror_(sheet, rows, tz);
      recordSyncRun_('syncFromSupabase', 'ok', startedAt, {
        processedCount: rows.length,
        details: { enrollments: enrollments.length, students: students.length, optOuts: optOuts.length, sessions: inviteDates.length }
      });
      ss.toast('✅ ' + enrollments.length + ' enrollments, ' + students.length + ' students', 'CRM Mirror');
    } catch (err) {
      log_('syncFromSupabase error: ' + err + (err.stack ? '\nStack: ' + err.stack : ''), 'ERROR');
      recordSyncRun_('syncFromSupabase', 'error', startedAt, { errorMessage: String(err) });
      throw err;
    }
  }, { toastOnSkip: true });
}

function writeMirror_(sheet, rows, tz) {
  var numCols = MIRROR_COLUMNS.length;
  var titles = MIRROR_COLUMNS.map(function (c) { return c.title; });

  // Keep whatever filter people had set, matched by column title.
  var savedCriteria = {};
  var oldFilter = sheet.getFilter();
  if (oldFilter) {
    var fr = oldFilter.getRange();
    sheet.getRange(1, fr.getColumn(), 1, fr.getNumColumns()).getValues()[0].forEach(function (title, i) {
      var cr = oldFilter.getColumnFilterCriteria(fr.getColumn() + i);
      if (cr && title) savedCriteria[title] = cr;
    });
    oldFilter.remove();
  }

  sheet.clear(); // content + formats; column widths, protection and notes stay
  sheet.clearConditionalFormatRules();
  sheet.getBandings().forEach(function (b) { b.remove(); });
  sheet.showColumns(1, sheet.getMaxColumns());

  var needRows = Math.max(rows.length + 1, 2);
  if (sheet.getMaxRows() < needRows) sheet.insertRowsAfter(sheet.getMaxRows(), needRows - sheet.getMaxRows());
  var bodyRows = sheet.getMaxRows() - 1;

  // Formats go on before the values: text columns are plain text, so '+353…' keeps
  // its plus, '0871…' its zero, and a form answer starting with '=' is never run as a formula.
  MIRROR_COLUMNS.forEach(function (col, i) {
    var body = sheet.getRange(2, i + 1, bodyRows, 1);
    body.setNumberFormat(col.date ? 'dd/mm/yyyy' : '@');
    if (col.center) body.setHorizontalAlignment('center');
    if (col.bold) body.setFontWeight('bold');
    sheet.setColumnWidth(i + 1, col.width);
  });
  sheet.getRange(2, 1, bodyRows, numCols)
    .setFontSize(10)
    .setVerticalAlignment('middle')
    .setWrapStrategy(SpreadsheetApp.WrapStrategy.CLIP);

  sheet.getRange(1, 1, 1, numCols).setValues([titles])
    .setFontWeight('bold').setFontSize(10).setFontColor('#ffffff').setBackground('#1a237e')
    .setHorizontalAlignment('center').setVerticalAlignment('middle')
    .setWrapStrategy(SpreadsheetApp.WrapStrategy.WRAP);
  sheet.setRowHeight(1, 32);
  if (rows.length) sheet.getRange(2, 1, rows.length, numCols).setValues(rows);

  sheet.getRange(1, 1, rows.length + 1, numCols)
    .applyRowBanding(SpreadsheetApp.BandingTheme.LIGHT_GREY, true, false)
    .setHeaderRowColor('#1a237e').setFirstRowColor('#ffffff').setSecondRowColor('#f5f7fa');
  sheet.setFrozenRows(1);
  MIRROR_COLUMNS.forEach(function (col, i) { if (col.hidden) sheet.hideColumns(i + 1); });

  var filter = sheet.getRange(1, 1, sheet.getMaxRows(), numCols).createFilter();
  titles.forEach(function (title, i) {
    if (savedCriteria[title]) filter.setColumnFilterCriteria(i + 1, savedCriteria[title]);
  });

  applyMirrorRules_(sheet, bodyRows);

  sheet.getRange(1, 1).setNote(
    'Last synced: ' + Utilities.formatDate(new Date(), tz, 'dd/MM/yyyy HH:mm') + '\n\n' +
    'Read-only copy of the CRM, refreshed every hour. Make changes in the CRM app: ' +
    'anything typed here is overwritten on the next sync.\n\n' +
    'Tip: use Data → Filter views for your own filters that don\'t affect other people.');

  if (!sheet.getProtections(SpreadsheetApp.ProtectionType.SHEET).length) {
    sheet.protect().setWarningOnly(true)
      .setDescription('CRM Mirror is overwritten every hour. Edit in the CRM app instead.');
  }
}

function applyMirrorRules_(sheet, bodyRows) {
  var col = function (title) {
    for (var i = 0; i < MIRROR_COLUMNS.length; i++) if (MIRROR_COLUMNS[i].title === title) return i + 1;
  };
  var body = function (title) { return sheet.getRange(2, col(title), bodyRows, 1); };
  var statusLetter = sheet.getRange(1, col('Status')).getA1Notation().replace(/\d+/g, '');
  var rules = [];

  // Sheets applies the first matching rule per cell, so cell rules come before the row rule.
  Object.keys(STATUS_STYLES_).forEach(function (label) {
    rules.push(SpreadsheetApp.newConditionalFormatRule().whenTextEqualTo(label)
      .setBackground(STATUS_STYLES_[label][0]).setFontColor(STATUS_STYLES_[label][1]).setBold(true)
      .setRanges([body('Status')]).build());
  });
  rules.push(SpreadsheetApp.newConditionalFormatRule().whenTextEqualTo(NO_ENROLLMENT_LABEL_)
    .setFontColor('#9e9e9e').setItalic(true).setRanges([body('Status')]).build());
  rules.push(SpreadsheetApp.newConditionalFormatRule().whenCellNotEmpty()
    .setBackground('#fff3e0').setFontColor('#e65100').setBold(true).setRanges([body('Flags')]).build());
  rules.push(SpreadsheetApp.newConditionalFormatRule().whenCellNotEmpty()
    .setBackground('#fff8e1').setRanges([body('Priority')]).build());
  rules.push(SpreadsheetApp.newConditionalFormatRule().whenTextEqualTo('Yes')
    .setBackground('#ffebee').setFontColor('#c62828').setBold(true).setRanges([body('Unsubscribed')]).build());
  rules.push(SpreadsheetApp.newConditionalFormatRule().whenTextStartsWith('Expired')
    .setBackground('#ffebee').setFontColor('#c62828').setBold(true).setRanges([body('Invite Expiry')]).build());
  rules.push(SpreadsheetApp.newConditionalFormatRule().whenTextStartsWith('Due in')
    .setBackground('#fff8e1').setFontColor('#e65100').setBold(true).setRanges([body('Invite Expiry')]).build());

  // Fade rows that are no longer active so the live pipeline stands out.
  rules.push(SpreadsheetApp.newConditionalFormatRule()
    .whenFormulaSatisfied('=OR($' + statusLetter + '2="Withdrawn",$' + statusLetter + '2="Rejected",$' + statusLetter + '2="' + NO_ENROLLMENT_LABEL_ + '")')
    .setFontColor('#9e9e9e')
    .setRanges([sheet.getRange(2, 1, bodyRows, MIRROR_COLUMNS.length)]).build());

  sheet.setConditionalFormatRules(rules);
}


// ==========================================
// SETUP, TRIGGERS & HEALTH CHECK
// ==========================================

var MANAGED_TRIGGERS_ = {
  syncFromSupabase: true,
  onFormSubmit: true,
  syncAllRecent: true,
  syncAllRecentRetry_: true
};

function setupTriggers() {
  var triggers = ScriptApp.getProjectTriggers();
  // Only delete known managed triggers so an in-progress resumeSyncAllRowsBatched trigger is preserved.
  for (var i = 0; i < triggers.length; i++) {
    if (MANAGED_TRIGGERS_[triggers[i].getHandlerFunction()]) {
      ScriptApp.deleteTrigger(triggers[i]);
    }
  }
  
  // Supabase → CRM Mirror every hour
  ScriptApp.newTrigger('syncFromSupabase').timeBased().everyHours(1).create();

  // Hourly Form → Supabase safety net for the last 20 responses
  ScriptApp.newTrigger('syncAllRecent').timeBased().everyHours(1).create();

  // Form → Supabase on every new answer
  ScriptApp.newTrigger('onFormSubmit').forSpreadsheet(SpreadsheetApp.getActiveSpreadsheet()).onFormSubmit().create();

  SpreadsheetApp.getActiveSpreadsheet().toast('Hourly mirror refresh, hourly catch-up, and form-submit sync are on.', 'CRM Setup ✅');
}

/**
 * Interactive diagnostic check from the CRM Sync menu: verifies Script Properties,
 * active triggers, Supabase connectivity, latest sync_runs telemetry, and recent SystemLogs errors.
 */
function runSyncHealthCheck() {
  var startedAt = new Date().toISOString();
  var ui = SpreadsheetApp.getUi();
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var props = PropertiesService.getScriptProperties();
  var lines = [];
  var hasErrors = false;
  var hasWarnings = false;

  // 1. Script Properties
  var url = (props.getProperty('SUPABASE_URL') || '').trim();
  var key = (props.getProperty('SUPABASE_KEY') || '').trim();
  var alertEmail = (props.getProperty('ALERT_EMAIL') || '').trim();
  if (url && key) {
    lines.push('✅ Script Properties: SUPABASE_URL & SUPABASE_KEY configured');
  } else {
    hasErrors = true;
    lines.push('❌ Script Properties: Missing ' + (!url ? 'SUPABASE_URL ' : '') + (!key ? 'SUPABASE_KEY' : ''));
  }
  lines.push(alertEmail ? '✅ Alert email: ' + alertEmail : '⚠️ Alert email (ALERT_EMAIL) not set');
  if (!alertEmail) hasWarnings = true;

  // 2. Active triggers
  var triggers = ScriptApp.getProjectTriggers();
  var activeHandlers = {};
  for (var i = 0; i < triggers.length; i++) {
    activeHandlers[triggers[i].getHandlerFunction()] = true;
  }
  var requiredTriggers = ['onFormSubmit', 'syncFromSupabase', 'syncAllRecent'];
  var missingTriggers = requiredTriggers.filter(function (fn) { return !activeHandlers[fn]; });
  if (missingTriggers.length === 0) {
    lines.push('✅ Automation triggers: all 3 active (' + requiredTriggers.join(', ') + ')');
  } else {
    hasWarnings = true;
    lines.push('⚠️ Missing triggers: ' + missingTriggers.join(', ') + ' — run Settings: Triggers');
  }

  // 3. Supabase connectivity + sync_runs observability
  var dbConnected = false;
  var syncRunsAvailable = false;
  if (url && key) {
    try {
      var probe = _fetch('courses?select=id&limit=1', 'get');
      if (Array.isArray(probe)) {
        dbConnected = true;
        lines.push('✅ Supabase connection: reachable');
      } else {
        hasErrors = true;
        lines.push('❌ Supabase connection: request failed (check SUPABASE_URL / SUPABASE_KEY)');
      }
    } catch (connErr) {
      hasErrors = true;
      lines.push('❌ Supabase connection error: ' + String(connErr).substring(0, 120));
    }

    if (dbConnected) {
      var recentRuns = _fetch('sync_runs?select=job_name,status,started_at&order=started_at.desc&limit=3', 'get');
      if (Array.isArray(recentRuns)) {
        syncRunsAvailable = true;
        if (recentRuns.length > 0) {
          lines.push('✅ Sync telemetry (sync_runs): active (latest: ' + recentRuns[0].job_name + ' · ' + recentRuns[0].status + ')');
        } else {
          lines.push('✅ Sync telemetry (sync_runs): ready (first run will be logged now)');
        }
      } else {
        hasWarnings = true;
        lines.push('⚠️ Sync telemetry table (sync_runs) not found — run supabase/107_sync_runs_observability.sql');
      }
    }
  }

  // 4. Recent ERROR rows in SystemLogs (last 24h)
  var recentErrors = 0;
  try {
    var logSheet = ss.getSheetByName('SystemLogs');
    if (logSheet && logSheet.getLastRow() > 1) {
      var start = Math.max(2, logSheet.getLastRow() - 100);
      var rows = logSheet.getRange(start, 1, logSheet.getLastRow() - start + 1, 2).getValues();
      var cutoff = Date.now() - 24 * 60 * 60 * 1000;
      for (var r = 0; r < rows.length; r++) {
        var ts = rows[r][0] instanceof Date ? rows[r][0].getTime() : Date.parse(String(rows[r][0]));
        if (String(rows[r][1]) === 'ERROR' && !isNaN(ts) && ts >= cutoff) recentErrors++;
      }
    }
  } catch (ignore) {}
  if (recentErrors > 0) {
    hasWarnings = true;
    lines.push('⚠️ SystemLogs: ' + recentErrors + ' ERROR entry/entries in the last 24h');
  } else {
    lines.push('✅ SystemLogs: 0 errors in the last 24h');
  }

  var overall = hasErrors ? 'error' : hasWarnings ? 'warn' : 'ok';
  if (dbConnected && syncRunsAvailable) {
    recordSyncRun_('healthCheck', overall, startedAt, {
      processedCount: 1,
      errorMessage: hasErrors ? lines.filter(function (l) { return l.indexOf('❌') === 0; }).join('; ') : null,
      details: { missingTriggers: missingTriggers, recentErrors24h: recentErrors }
    });
  }

  ui.alert(
    'CRM Sync Health Check (v2.6)',
    lines.join('\n') + '\n\nOverall: ' + (overall === 'ok' ? 'HEALTHY' : overall === 'warn' ? 'ATTENTION NEEDED' : 'ERROR'),
    ui.ButtonSet.OK
  );
}

/**
 * Logs a message to the execution log and the SystemLogs sheet (last ~1000 entries).
 * When level === 'ERROR' and ALERT_EMAIL is set in Script Properties, sends a
 * throttled email alert (at most once every 30 minutes).
 */
function log_(message, level) {
  level = level || 'INFO';
  var timestamp = new Date();
  if (level === 'ERROR') console.error('[ERROR] ' + message);
  else console.log('[' + level + '] ' + message);

  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName('SystemLogs');
    if (!sheet) {
      sheet = ss.insertSheet('SystemLogs');
      sheet.appendRow(['Timestamp', 'Level', 'Message']);
      sheet.getRange('A1:C1').setFontWeight('bold');
      sheet.setFrozenRows(1);
    }
    
    sheet.appendRow([timestamp, level, message]);

    // Trim in one go every ~100 entries instead of deleting a row on every call.
    var lastRow = sheet.getLastRow();
    if (lastRow > 1100) {
      sheet.deleteRows(2, lastRow - 1000);
    }
  } catch (e) {
    console.error('Failed to write log to SystemLogs sheet: ' + e);
  }

  if (level === 'ERROR') {
    try {
      var props = PropertiesService.getScriptProperties();
      var alertEmail = (props.getProperty('ALERT_EMAIL') || '').trim();
      if (alertEmail) {
        var ALERT_THROTTLE_MS = 30 * 60 * 1000; // 30 minutes
        var nowMs = Date.now();
        var lastAlertRaw = props.getProperty('LAST_ALERT_AT');
        var lastAlertMs = lastAlertRaw ? parseInt(lastAlertRaw, 10) : 0;
        if (!lastAlertMs || isNaN(lastAlertMs) || (nowMs - lastAlertMs) >= ALERT_THROTTLE_MS) {
          props.setProperty('LAST_ALERT_AT', String(nowMs));
          var ssName = '';
          try { ssName = SpreadsheetApp.getActiveSpreadsheet().getName(); } catch (ignore) {}
          MailApp.sendEmail({
            to: alertEmail,
            subject: '[CRM Sync ERROR]' + (ssName ? ' ' + ssName : ''),
            body: 'An error occurred in CRM Sync (' + timestamp.toISOString() + '):\n\n' +
              message + '\n\n(Further error emails are throttled for 30 minutes. Check the SystemLogs sheet for full details.)'
          });
        }
      }
    } catch (alertErr) {
      console.error('Failed to send error alert email: ' + alertErr);
    }
  }
}

// ==========================================
// PHONE NUMBERS SYNC
// ==========================================

/**
 * Fast dedicated function to scan all rows in the Google Sheet,
 * find students whose phone number is missing in Supabase, and update them.
 */
function syncMissingPhoneNumbers() {
  var startedAt = new Date().toISOString();
  withScriptLock_('syncMissingPhoneNumbers', function () {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName(SOURCE_SHEET_NAME);
    if (!sheet) {
      ss.toast('Sheet "' + SOURCE_SHEET_NAME + '" not found.', 'Error');
      recordSyncRun_('syncMissingPhoneNumbers', 'error', startedAt, { errorMessage: 'Source sheet not found: ' + SOURCE_SHEET_NAME });
      return;
    }

    var lastRow = sheet.getLastRow();
    var numCols = sheet.getLastColumn();
    if (lastRow < 2 || numCols < 3) {
      ss.toast('No data in ' + SOURCE_SHEET_NAME, 'CRM Sync');
      recordSyncRun_('syncMissingPhoneNumbers', 'ok', startedAt, { processedCount: 0 });
      return;
    }

    ss.toast('Fetching students from Supabase...', 'Phone Sync');
    var allStudents = _fetchAll('students', 'select=id,first_name,last_name,email,phone');
    if (!allStudents || allStudents.length === 0) {
      ss.toast('No students found in Supabase.', 'Error');
      recordSyncRun_('syncMissingPhoneNumbers', 'error', startedAt, { errorMessage: 'Could not read students from Supabase' });
      return;
    }

    var studentsByEmail = {};
    var studentsByName = {};
    for (var i = 0; i < allStudents.length; i++) {
      var st = allStudents[i];
      if (st.email) {
        var emKey = String(st.email).trim().toLowerCase();
        if (!studentsByEmail[emKey]) studentsByEmail[emKey] = [];
        studentsByEmail[emKey].push(st);
      }
      var nameKey = (String(st.first_name || '').trim().toLowerCase() + '|' + String(st.last_name || '').trim().toLowerCase()).replace(/\s+/g, '');
      if (nameKey !== '|') {
        studentsByName[nameKey] = st;
      }
    }

    var headers = sheet.getRange(1, 1, 1, numCols).getValues()[0];
    var headerMap = getSourceHeaderMap_(headers);

    if (headerMap.phone === -1) {
      ss.toast('Could not detect Phone column in ' + SOURCE_SHEET_NAME + '. Check column headers.', 'Error');
      recordSyncRun_('syncMissingPhoneNumbers', 'error', startedAt, { errorMessage: 'Could not detect Phone column' });
      return;
    }

    var values = sheet.getRange(2, 1, lastRow - 1, numCols).getValues();
    var updatedCount = 0;
    var failedCount = 0;
    var alreadySetCount = 0;
    var notFoundCount = 0;

    for (var r = 0; r < values.length; r++) {
      var row = values[r];
      var rawPhone = row[headerMap.phone];
      var normalizedPhone = normalizePhone(rawPhone);
      if (!normalizedPhone) continue;

      var email = getRowEmail_(row, headerMap);

      var fName = headerMap.firstName !== -1 ? String(row[headerMap.firstName] || '').trim() : '';
      var lName = headerMap.lastName !== -1 ? String(row[headerMap.lastName] || '').trim() : '';

      var targetStudent = null;
      if (email && studentsByEmail[email]) {
        var candidates = studentsByEmail[email];
        for (var c = 0; c < candidates.length; c++) {
          if (areNamesSimilar_(fName, lName, candidates[c].first_name, candidates[c].last_name)) {
            targetStudent = candidates[c];
            break;
          }
        }
        if (!targetStudent && candidates.length === 1) {
          targetStudent = candidates[0];
        }
      }

      if (!targetStudent) {
        var nKey = (fName.toLowerCase() + '|' + lName.toLowerCase()).replace(/\s+/g, '');
        if (studentsByName[nKey]) {
          targetStudent = studentsByName[nKey];
        }
      }

      if (!targetStudent) {
        notFoundCount++;
        continue;
      }

      var currPhone = targetStudent.phone ? String(targetStudent.phone).trim() : '';
      if (!currPhone || currPhone === '' || currPhone === '+0000000') {
        var res = _fetch('students?id=eq.' + targetStudent.id, 'patch', { 
          phone: normalizedPhone,
          last_synced_at: new Date().toISOString()
        });
        if (res !== null) {
          targetStudent.phone = normalizedPhone;
          updatedCount++;
          Logger.log('Updated phone for ' + targetStudent.first_name + ' ' + targetStudent.last_name + ' (' + targetStudent.email + ') -> ' + normalizedPhone);
        } else {
          failedCount++;
          log_('syncMissingPhoneNumbers: failed to update phone for student ' + targetStudent.id + ' (' + targetStudent.email + ')', 'ERROR');
        }
      } else {
        alreadySetCount++;
      }
    }

    var summary = '✅ Done! Updated ' + updatedCount + ' phone numbers.';
    if (alreadySetCount > 0) summary += ' (' + alreadySetCount + ' already set)';
    if (notFoundCount > 0) summary += ' (' + notFoundCount + ' not matched in CRM)';
    if (failedCount > 0) summary += ' (' + failedCount + ' failed — check SystemLogs)';
    recordSyncRun_('syncMissingPhoneNumbers', failedCount > 0 ? 'warn' : 'ok', startedAt, {
      processedCount: updatedCount,
      skippedCount: alreadySetCount + notFoundCount,
      errorMessage: failedCount > 0 ? failedCount + ' phone update(s) failed' : null,
      details: { updated: updatedCount, alreadySet: alreadySetCount, notFound: notFoundCount, failed: failedCount }
    });
    ss.toast(summary, 'Phone Sync Complete');
  }, { toastOnSkip: true });
}

// ==========================================
// MISSING LANGUAGES (one-off catch-up)
// ==========================================
// Before migration 81 a student got one enrollment per course: a second language ticked in the
// form, or asked for in a later answer, was dropped. These add those languages for students who
// are still only queued in the course (every enrollment "requested"), each with the date of the
// earliest answer that asked for it, so the place in that language's queue is the fair one.
// Students invited, confirmed, finished, withdrawn or rejected in the course are left alone.

var MISSING_LANGUAGES_SHEET_NAME = 'Missing languages';

/** Lists the languages that would be added, on the "Missing languages" sheet. Changes nothing. */
function previewMissingLanguages() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var found = findMissingLanguages_();
  if (!found) return;
  writeMissingLanguagesSheet_(found);
  ss.toast(found.length + ' language(s) to add — see the "' + MISSING_LANGUAGES_SHEET_NAME + '" sheet.', 'Missing languages');
}

/** Adds the languages previewMissingLanguages() lists, after a confirmation. */
function addMissingLanguages() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var ui = SpreadsheetApp.getUi();
  var found = findMissingLanguages_();
  if (!found) return;
  writeMissingLanguagesSheet_(found);
  if (found.length === 0) {
    ss.toast('Nothing to add: every language asked for is already in the CRM.', 'Missing languages');
    return;
  }

  var answer = ui.alert('Add missing languages',
    'Add ' + found.length + ' enrollment(s) as Requested, each with the date of the form answer that asked for it?\n' +
    'The list is on the "' + MISSING_LANGUAGES_SHEET_NAME + '" sheet.', ui.ButtonSet.YES_NO);
  if (answer !== ui.Button.YES) return;

  // Acquire script lock after the modal confirmation so an idle prompt never blocks onFormSubmit
  withScriptLock_('addMissingLanguages', function () {
    var rows = found.map(function (m) {
      return { student_id: m.studentId, course_id: m.courseId, course_variant: m.language, status: 'requested', created_at: m.registered };
    });
    for (var i = 0; i < rows.length; i += BATCH_SIZE) {
      var batchRes = _fetch('enrollments?on_conflict=student_id,course_id,course_variant', 'post', rows.slice(i, i + BATCH_SIZE), {
        'Prefer': 'resolution=ignore-duplicates'
      });
      if (batchRes === null) {
        log_('addMissingLanguages: failed to upsert batch starting at index ' + i, 'ERROR');
        throw new Error('Failed to upsert missing languages batch at index ' + i + '.');
      }
    }

    // What the database let in: before migration 81 its duplicate check skips every second language
    var left = findMissingLanguages_();
    if (!left) return;
    writeMissingLanguagesSheet_(left);
    var added = found.length - left.length;
    log_('Missing languages: added ' + added + ' of ' + found.length, 'INFO');
    if (added === 0) {
      ui.alert('Nothing was added. Run supabase/81_language_queues.sql in Supabase first: without it the database skips a second language on a course.');
    } else {
      ss.toast('✅ Added ' + added + ' language(s)' + (left.length ? ', ' + left.length + ' not added (still on the sheet)' : '') + '.', 'Missing languages');
    }
  }, { toastOnSkip: true });
}

/**
 * The languages students asked for in the form but don't queue in, for courses where they are only
 * queued: [{ studentId, name, email, courseId, courseName, language, registered, queued }].
 * Returns null (after a toast) if Supabase could not be read.
 */
function findMissingLanguages_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(SOURCE_SHEET_NAME);
  if (!sheet) {
    ss.toast('Sheet "' + SOURCE_SHEET_NAME + '" not found.', 'Error');
    return null;
  }
  var lastRow = sheet.getLastRow();
  var numCols = sheet.getLastColumn();
  if (lastRow < 2 || numCols < 3) return [];

  warmUpCourseCache();
  var students = _fetchAll('students', 'select=id,first_name,last_name,email');
  var enrollments = _fetchAll('enrollments', 'select=id,student_id,course_id,status,course_variant');
  if (!students || !enrollments) {
    ss.toast('Could not read students or enrollments from Supabase.', 'Error');
    return null;
  }

  var studentsByEmail = {};
  students.forEach(function (st) {
    var email = String(st.email || '').trim().toLowerCase();
    if (!email) return;
    (studentsByEmail[email] = studentsByEmail[email] || []).push(st);
  });
  var enrollmentsByStudentCourse = {};
  enrollments.forEach(function (e) {
    var key = e.student_id + '_' + e.course_id;
    (enrollmentsByStudentCourse[key] = enrollmentsByStudentCourse[key] || []).push(e);
  });
  // Course columns by name, without creating courses the CRM doesn't have
  var courseIdByLowerName = {};
  for (var name in COURSE_CACHE) courseIdByLowerName[name.toLowerCase()] = COURSE_CACHE[name];

  var headers = sheet.getRange(1, 1, 1, numCols).getValues()[0].map(String);
  var headerMap = getSourceHeaderMap_(headers);
  var values = sheet.getRange(2, 1, lastRow - 1, numCols).getValues();

  // Every language each student asked for per course, with the earliest answer that asked for it
  var asked = {};
  for (var r = 0; r < values.length; r++) {
    var row = values[r];
    var email = getRowEmail_(row, headerMap);
    if (!email) continue;
    var fName = headerMap.firstName !== -1 ? String(row[headerMap.firstName] || '').trim() : '';
    var lName = headerMap.lastName !== -1 ? String(row[headerMap.lastName] || '').trim() : '';
    var student = null;
    var candidates = studentsByEmail[email] || [];
    for (var c = 0; c < candidates.length && !student; c++) {
      var cand = candidates[c];
      var sameName = String(cand.first_name || '').toLowerCase() === fName.toLowerCase() &&
        String(cand.last_name || '').toLowerCase() === lName.toLowerCase();
      if (sameName || areNamesSimilar_(fName, lName, cand.first_name, cand.last_name)) student = cand;
    }
    if (!student) continue;
    var registered = formatIsoDateTime(headerMap.timestamp !== -1 ? row[headerMap.timestamp] : '');

    for (var ci = 0; ci < headerMap.courseIndices.length; ci++) {
      var col = headerMap.courseIndices[ci];
      var courseName = headers[col];
      var strVal = String(row[col] || '').trim();
      if (!strVal || strVal.indexOf('@') !== -1) continue;
      var courseId = courseIdByLowerName[normalizeCourseName_(courseName).toLowerCase()];
      if (!courseId) continue;
      var parts = strVal.split(',');
      for (var p = 0; p < parts.length; p++) {
        if (!parts[p].trim()) continue;
        var language = cleanVariant_(courseName, parts[p].trim());
        var key = student.id + '_' + courseId + '_' + language.toLowerCase();
        if (asked[key] && asked[key].registered <= registered) continue;
        asked[key] = {
          studentId: student.id,
          name: (String(student.first_name || '') + ' ' + String(student.last_name || '')).trim(),
          email: email,
          courseId: courseId,
          courseName: normalizeCourseName_(courseName),
          language: language,
          registered: registered
        };
      }
    }
  }

  var missing = [];
  for (var k in asked) {
    var m = asked[k];
    var current = enrollmentsByStudentCourse[m.studentId + '_' + m.courseId] || [];
    // Only students who are still just queued in the course
    if (current.length === 0) continue;
    if (current.some(function (e) { return e.status !== 'requested'; })) continue;
    var queued = current.map(function (e) { return cleanVariant_(m.courseName, e.course_variant); });
    var hasIt = queued.some(function (q) { return q.toLowerCase() === m.language.toLowerCase(); });
    if (hasIt) continue;
    m.queued = queued.join(', ');
    missing.push(m);
  }
  missing.sort(function (a, b) {
    return a.courseName.localeCompare(b.courseName) || a.name.localeCompare(b.name) || a.language.localeCompare(b.language);
  });
  return missing;
}

function writeMissingLanguagesSheet_(missing) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(MISSING_LANGUAGES_SHEET_NAME) || ss.insertSheet(MISSING_LANGUAGES_SHEET_NAME);
  sheet.clear();
  var rows = [['Student', 'Email', 'Course', 'Add language', 'Registered (form)', 'Already queued for']];
  missing.forEach(function (m) {
    rows.push([m.name, m.email, m.courseName, m.language, new Date(m.registered), m.queued]);
  });
  sheet.getRange(1, 1, rows.length, rows[0].length).setValues(rows);
  sheet.getRange(1, 1, 1, rows[0].length).setFontWeight('bold');
  sheet.setFrozenRows(1);
  if (missing.length) sheet.getRange(2, 5, missing.length, 1).setNumberFormat('dd/MM/yyyy HH:mm');
}
