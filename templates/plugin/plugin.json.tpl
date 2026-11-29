{
  "id": "__ID__",
  "name": "__NAME__",
  "version": "0.1.0",
  "engine": ">=1.0.0 <3.0.0",
  "description": "__DESCRIPTION__",
  "author": "__AUTHOR__",
  "server": "server/index.mjs",
  "permissions": ["http:route", "fs:read", "fs:write"],
  "client": {
    "entry": "client/index.html",
    "nav": [
      {
        "path": "client/index.html",
        "label": "__NAME__",
        "placement": "sidebar"
      }
    ]
  },
  "settings": [
    { "key": "greeting", "type": "string", "default": "你好", "label": "问候语" },
    { "key": "maxEntries", "type": "number", "default": 50, "label": "最多显示条目" }
  ],
  "defaultEnabled": false
}
