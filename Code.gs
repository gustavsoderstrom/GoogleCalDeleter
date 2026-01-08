/**
 * Bulk Calendar Delete with Batching
 * Handles 500+ calendars without timeout using batched processing
 *
 * Based on Neil@GCalTools script, enhanced with:
 * - Batched listing and deletion (200 per batch)
 * - Automatic continuation via time-based triggers
 * - Primary calendar protection safeguards
 * - Progress tracking via ScriptProperties
 */

// ============================================================================
// CONFIGURATION
// ============================================================================

const CONFIG = {
  BATCH_SIZE: 200,              // Calendars per batch for background processing
  INITIAL_BATCH_SIZE: 5,        // Small batch for initial call (allows UI to start polling)
  TIME_LIMIT_MS: 270000,        // 4.5 minutes (buffer before 6-min limit)
  POLL_INTERVAL_MS: 2000,       // UI polls every 2 seconds
  TRIGGER_DELAY_MS: 100,        // 100ms delay between batches (faster continuation)
  MAX_RETRIES: 3                // Retry attempts for failed deletions
};

// ============================================================================
// WEB APP ENTRY POINT
// ============================================================================

function doGet() {
  return HtmlService.createHtmlOutputFromFile("Index")
    .setTitle("Bulk Calendar Delete")
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

// ============================================================================
// PRIMARY CALENDAR PROTECTION
// ============================================================================

/**
 * Get the primary calendar ID - this calendar can NEVER be deleted
 */
function getPrimaryCalendarId() {
  return CalendarApp.getDefaultCalendar().getId();
}

/**
 * Check if a calendar ID is the primary calendar
 */
function isPrimaryCalendar(calId) {
  return calId === getPrimaryCalendarId();
}

// ============================================================================
// STATE MANAGEMENT
// ============================================================================

/**
 * Save state to ScriptProperties for continuation between executions
 */
function saveState(state) {
  const props = PropertiesService.getScriptProperties();
  props.setProperty('batchState', JSON.stringify(state));
}

/**
 * Load state from ScriptProperties
 */
function loadState() {
  const props = PropertiesService.getScriptProperties();
  const stateJson = props.getProperty('batchState');
  if (stateJson) {
    return JSON.parse(stateJson);
  }
  return null;
}

/**
 * Clear saved state
 */
function clearState() {
  const props = PropertiesService.getScriptProperties();
  props.deleteProperty('batchState');
}

/**
 * Check if we're approaching the execution time limit
 */
function isTimeRunningOut(startTime) {
  return (Date.now() - startTime) > CONFIG.TIME_LIMIT_MS;
}

// ============================================================================
// TRIGGER MANAGEMENT
// ============================================================================

/**
 * Create a time-based trigger to continue the operation
 */
function createContinuationTrigger() {
  // Clean up any existing triggers first
  cleanupTriggers();

  ScriptApp.newTrigger('continueOperation')
    .timeBased()
    .after(CONFIG.TRIGGER_DELAY_MS)
    .create();
}

/**
 * Clean up all continuation triggers
 */
function cleanupTriggers() {
  const triggers = ScriptApp.getProjectTriggers();
  triggers.forEach(trigger => {
    if (trigger.getHandlerFunction() === 'continueOperation') {
      ScriptApp.deleteTrigger(trigger);
    }
  });
}

/**
 * Trigger handler - routes to the correct continue function
 */
function continueOperation() {
  const state = loadState();
  if (!state) {
    cleanupTriggers();
    return;
  }

  if (state.operation === 'list') {
    continueListingCalendars();
  } else if (state.operation === 'delete') {
    continueDeleting();
  }
}

// ============================================================================
// BATCHED LISTING
// ============================================================================

/**
 * Start batched listing of calendars
 * @param {string} keyword - Filter keyword (case-insensitive)
 * @returns {Object} - Status and partial/complete results
 */
function listCalendarsBatched(keyword) {
  const startTime = Date.now();
  const primaryCalendarId = getPrimaryCalendarId();

  // Initialize state
  const state = {
    operation: 'list',
    keyword: keyword || '',
    calendars: [],
    totalFound: 0,
    pageToken: null,
    status: 'in_progress',
    startTime: startTime
  };

  return fetchCalendarBatch(state, primaryCalendarId, startTime);
}

/**
 * Continue listing calendars from saved state
 */
function continueListingCalendars() {
  const state = loadState();
  if (!state || state.operation !== 'list') {
    cleanupTriggers();
    clearState();
    return;
  }

  const startTime = Date.now();
  const primaryCalendarId = getPrimaryCalendarId();

  fetchCalendarBatch(state, primaryCalendarId, startTime);
}

/**
 * Fetch a batch of calendars
 */
function fetchCalendarBatch(state, primaryCalendarId, startTime) {
  const keyword = state.keyword.toLowerCase();
  let pageToken = state.pageToken;
  let calendars = state.calendars || [];
  let processedPages = 0;

  try {
    do {
      // Check time limit
      if (isTimeRunningOut(startTime) && processedPages > 0) {
        // Save state and create continuation trigger
        state.pageToken = pageToken;
        state.calendars = calendars;
        state.status = 'in_progress';
        saveState(state);
        createContinuationTrigger();

        return {
          status: 'in_progress',
          calendars: calendars,
          totalSoFar: calendars.length,
          message: `Found ${calendars.length} matching calendars so far. Continuing in background...`
        };
      }

      // Fetch batch from Calendar API
      const response = Calendar.CalendarList.list({
        maxResults: CONFIG.BATCH_SIZE,
        pageToken: pageToken,
        showHidden: true
      });

      if (response.items && response.items.length > 0) {
        response.items.forEach(cal => {
          // SAFETY: Never include primary calendar
          if (cal.id === primaryCalendarId) {
            return;
          }

          const name = cal.summaryOverride || cal.summary || '';

          // Filter by keyword if provided
          if (!keyword || name.toLowerCase().includes(keyword)) {
            calendars.push({
              id: cal.id,
              name: name,
              hidden: cal.hidden === true,
              isPrimary: false,
              accessRole: cal.accessRole,
              isOwner: cal.accessRole === 'owner'
            });
          }
        });
      }

      pageToken = response.nextPageToken;
      processedPages++;

    } while (pageToken);

    // Completed - clear state and return results
    clearState();
    cleanupTriggers();

    return {
      status: 'completed',
      calendars: calendars,
      total: calendars.length,
      message: `Found ${calendars.length} calendar(s) matching "${state.keyword || 'all'}"`
    };

  } catch (error) {
    // Save error state
    state.status = 'error';
    state.error = error.message;
    saveState(state);
    cleanupTriggers();

    return {
      status: 'error',
      calendars: calendars,
      error: error.message
    };
  }
}

// ============================================================================
// BATCHED DELETION
// ============================================================================

/**
 * Start batched deletion of calendars
 * @param {string[]} calendarIds - Array of calendar IDs to delete
 * @returns {Object} - Status and results
 */
function deleteCalendarsBatched(calendarIds) {
  const startTime = Date.now();
  const primaryCalendarId = getPrimaryCalendarId();

  // SAFETY: Filter out primary calendar - it should NEVER be in the list
  const safeIds = calendarIds.filter(id => {
    if (id === primaryCalendarId) {
      console.warn('BLOCKED: Attempt to delete primary calendar was prevented');
      return false;
    }
    return true;
  });

  if (safeIds.length === 0) {
    return {
      status: 'completed',
      deleted: 0,
      failed: 0,
      message: 'No calendars to delete (primary calendar was filtered out)'
    };
  }

  // Initialize state
  const state = {
    operation: 'delete',
    calendarIds: safeIds,
    remainingIds: [...safeIds],
    deletedCount: 0,
    failedCount: 0,
    failedCalendars: [],
    status: 'in_progress',
    startTime: startTime,
    isInitialCall: true  // Flag for smaller initial batch
  };

  return processDeleteBatch(state, primaryCalendarId, startTime);
}

/**
 * Continue deleting calendars from saved state
 */
function continueDeleting() {
  const state = loadState();
  if (!state || state.operation !== 'delete') {
    cleanupTriggers();
    clearState();
    return;
  }

  const startTime = Date.now();
  const primaryCalendarId = getPrimaryCalendarId();

  processDeleteBatch(state, primaryCalendarId, startTime);
}

/**
 * Process a batch of calendar deletions
 */
function processDeleteBatch(state, primaryCalendarId, startTime) {
  let processed = 0;
  const totalToDelete = state.calendarIds.length;

  // Use smaller batch size for initial call so UI can start polling quickly
  const batchSize = state.isInitialCall ? CONFIG.INITIAL_BATCH_SIZE : CONFIG.BATCH_SIZE;

  try {
    while (state.remainingIds.length > 0) {
      // Check time limit after processing some calendars
      if (processed > 0 && isTimeRunningOut(startTime)) {
        // Save state and create continuation trigger
        state.status = 'in_progress';
        state.isInitialCall = false;  // Clear flag for next batch
        saveState(state);
        createContinuationTrigger();

        return {
          status: 'in_progress',
          deleted: state.deletedCount,
          failed: state.failedCount,
          total: totalToDelete,
          remaining: state.remainingIds.length,
          progress: Math.round((state.deletedCount / totalToDelete) * 100),
          message: `Deleted ${state.deletedCount} of ${totalToDelete}. Continuing in background...`
        };
      }

      // Check batch size limit
      if (processed >= batchSize) {
        state.status = 'in_progress';
        state.isInitialCall = false;  // Clear flag for next batch
        saveState(state);
        createContinuationTrigger();

        return {
          status: 'in_progress',
          deleted: state.deletedCount,
          failed: state.failedCount,
          total: totalToDelete,
          remaining: state.remainingIds.length,
          progress: Math.round((state.deletedCount / totalToDelete) * 100),
          message: `Deleted ${state.deletedCount} of ${totalToDelete}. Processing next batch...`
        };
      }

      const calId = state.remainingIds.shift();

      // SAFETY: Double-check this isn't the primary calendar
      if (calId === primaryCalendarId) {
        console.warn('BLOCKED: Primary calendar deletion attempt in processDeleteBatch');
        continue;
      }

      const result = deleteCalendarWithRetry(calId);

      if (result.success) {
        state.deletedCount++;
      } else {
        state.failedCount++;
        state.failedCalendars.push({ id: calId, error: result.error });
      }

      processed++;

      // Save state after every deletion for real-time progress tracking
      state.status = 'in_progress';
      saveState(state);
    }

    // Completed - clear state and return final results
    clearState();
    cleanupTriggers();

    let message = `Successfully deleted ${state.deletedCount} calendar(s).`;
    if (state.failedCount > 0) {
      message = `Deleted ${state.deletedCount} calendar(s). Failed to delete ${state.failedCount} calendar(s).`;
    }

    return {
      status: 'completed',
      deleted: state.deletedCount,
      failed: state.failedCount,
      failedCalendars: state.failedCalendars,
      message: message
    };

  } catch (error) {
    state.status = 'error';
    state.error = error.message;
    saveState(state);
    cleanupTriggers();

    return {
      status: 'error',
      deleted: state.deletedCount,
      failed: state.failedCount,
      error: error.message
    };
  }
}

/**
 * Delete a single calendar with retry logic
 */
function deleteCalendarWithRetry(calId, maxRetries = CONFIG.MAX_RETRIES) {
  const primaryCalendarId = getPrimaryCalendarId();

  // SAFETY: Final check before deletion
  if (calId === primaryCalendarId) {
    console.error('CRITICAL: Blocked attempt to delete primary calendar in deleteCalendarWithRetry');
    return { success: false, error: 'Cannot delete primary calendar' };
  }

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      // Try to delete the calendar (if owned)
      const calendar = CalendarApp.getCalendarById(calId);
      if (calendar) {
        calendar.deleteCalendar();
        return { success: true, action: 'deleted' };
      }
      return { success: false, error: 'Calendar not found' };
    } catch (e) {
      // If it's a subscribed calendar, try to unsubscribe instead
      try {
        const calendar = CalendarApp.getCalendarById(calId);
        if (calendar) {
          calendar.unsubscribeFromCalendar();
          return { success: true, action: 'unsubscribed' };
        }
      } catch (unsubError) {
        // If this is the last attempt, return failure
        if (attempt === maxRetries - 1) {
          console.error(`Failed to delete calendar ${calId} after ${maxRetries} attempts: ${e.message}`);
          return { success: false, error: e.message };
        }

        // Exponential backoff: wait before retrying
        const waitTime = Math.pow(2, attempt) * 1000; // 1s, 2s, 4s
        Utilities.sleep(waitTime);
      }
    }
  }

  return { success: false, error: 'Max retries exceeded' };
}

// ============================================================================
// STATUS AND CONTROL
// ============================================================================

/**
 * Get current operation status for UI polling
 */
function getOperationStatus() {
  const state = loadState();

  if (!state) {
    return {
      status: 'idle',
      message: 'No operation in progress'
    };
  }

  if (state.operation === 'list') {
    return {
      status: state.status,
      operation: 'list',
      found: state.calendars ? state.calendars.length : 0,
      message: state.status === 'in_progress'
        ? `Found ${state.calendars ? state.calendars.length : 0} calendars so far...`
        : state.error || 'Listing complete'
    };
  }

  if (state.operation === 'delete') {
    const total = state.calendarIds ? state.calendarIds.length : 0;
    const deleted = state.deletedCount || 0;
    const failed = state.failedCount || 0;
    const processed = deleted + failed;
    const remaining = total - processed;

    return {
      status: state.status,
      operation: 'delete',
      deleted: deleted,
      failed: failed,
      total: total,
      remaining: remaining,
      progress: total > 0 ? Math.round((processed / total) * 100) : 0,
      message: state.status === 'in_progress'
        ? `Deleted ${deleted} of ${total}` + (failed > 0 ? ` (${failed} failed)` : '')
        : state.error || 'Deletion complete'
    };
  }

  return {
    status: 'unknown',
    message: 'Unknown state'
  };
}

/**
 * Cancel the current operation
 */
function cancelOperation() {
  cleanupTriggers();
  const state = loadState();
  clearState();

  if (state) {
    return {
      cancelled: true,
      operation: state.operation,
      message: `Cancelled ${state.operation} operation. ` +
        (state.operation === 'delete'
          ? `${state.deletedCount || 0} calendars were deleted before cancellation.`
          : `${state.calendars ? state.calendars.length : 0} calendars were found before cancellation.`)
    };
  }

  return {
    cancelled: true,
    message: 'No operation was in progress'
  };
}

// ============================================================================
// LEGACY FUNCTIONS (for backwards compatibility)
// ============================================================================

/**
 * List calendars (non-batched, for quick searches)
 * Still filters out primary calendar for safety
 */
function listCalendars(keyword) {
  return listCalendarsBatched(keyword);
}

/**
 * Delete selected calendars (routes to batched version)
 */
function deleteSelectedCalendars(calendarIds) {
  return deleteCalendarsBatched(calendarIds);
}
