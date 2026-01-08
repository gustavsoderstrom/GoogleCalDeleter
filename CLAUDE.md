# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Google Apps Script web application for bulk deleting Google Calendars. Designed to handle 500+ calendars without hitting Apps Script timeout limits (6 minutes) through batched processing with automatic continuation triggers.

## Technology Stack

- **Google Apps Script** (.gs files)
- **HTML/CSS/JavaScript** for the web UI (served via `HtmlService`)
- **Google Calendar API** (advanced service) for listing calendars
- **CalendarApp** for deletion/unsubscription operations

## Architecture

The application uses a **batched processing pattern** to handle large operations:

1. **Initial request** starts the operation and processes a small batch (5 items for deletions)
2. **State persistence** via `ScriptProperties` allows operations to survive execution timeouts
3. **Time-based triggers** (`continueOperation`) automatically continue work in new execution contexts
4. **UI polling** (every 2 seconds) retrieves progress from `getOperationStatus()`

Key safety feature: Primary calendar is protected at multiple layers - never appears in listings, filtered from deletion arrays, and checked again before each delete operation.

## File Structure

- `Code.gs` - Server-side Apps Script (entry points, API handlers, batched operations)
- `Index.html` - Complete web UI (HTML, CSS, and JavaScript in one file)

## Development

This is a Google Apps Script project. To develop:

1. Open the Apps Script editor at https://script.google.com
2. Create or open a project and paste the files
3. Enable the **Google Calendar API** advanced service (Services > Add a service)
4. Deploy as a web app (Deploy > New deployment > Web app)

## Key Functions

**Entry Points (called from UI via `google.script.run`):**
- `doGet()` - Serves the web app
- `listCalendarsBatched(keyword)` - Start calendar listing with optional filter
- `deleteCalendarsBatched(calendarIds)` - Start bulk deletion
- `getOperationStatus()` - Polling endpoint for progress
- `cancelOperation()` - Stop current operation

**Internal (triggered by time-based triggers):**
- `continueOperation()` - Router for continuation triggers
- `continueListingCalendars()` / `continueDeleting()` - Resume batched work

## Configuration

Constants in `CONFIG` object at top of `Code.gs`:
- `BATCH_SIZE: 200` - Calendars per batch for background processing
- `INITIAL_BATCH_SIZE: 5` - Small initial batch to allow UI polling to start
- `TIME_LIMIT_MS: 270000` - 4.5 minute limit (buffer before 6-min Apps Script limit)
- `MAX_RETRIES: 3` - Retry attempts for failed deletions
