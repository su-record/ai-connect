"""AI Connect — async relay bridge between external desktop/LLM apps and Pickle.

Pickle does not expose an inbound API, so external apps and Pickle
exchange messages by polling an HTTP inbox on a relay server.
This backend calls that inbox on Pickle's behalf and keeps the latest messages in SQLite.

The screen flow starts with activation.
  1) /api/activate — checks the connection and activates.
       · Default: your own server — server URL (+ token, only if the server requires one)
       · Subscription: hosted server — fixed address (vica.torylabs.dev) + auth token
  2) Sync and the message bridge open only after activation.
  3) /api/disconnect — clears the settings and returns to the first (activation) screen.

A connection is defined only by the server address and auth token. No extra value such as a room ID is used.

This file is the entry point. The actual code is split across the pickle_connect package (listed in pickle_connect/__init__.py).
"""

import os
import sys

# Find the sibling pickle_connect package no matter which folder Pickle or flask run loads this from.
HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

from flask import Flask  # noqa: E402

from pickle_connect import connect, messages, web  # noqa: E402

# Resolve screen files (static/) relative to this folder. When loaded by file path, Flask
# cannot work out this folder and looks for static/ in the current working directory.
app = Flask(__name__, root_path=HERE)
app.register_blueprint(connect.bp)
app.register_blueprint(messages.bp)
app.teardown_appcontext(web.close_db)
