CREATE TABLE schema_version (version INTEGER);
CREATE TABLE booth_items (
   id INTEGER PRIMARY KEY NOT NULL,
   name TEXT NOT NULL,
   shop_subdomain TEXT NOT NULL,
   thumbnail_url TEXT,
   sub_category INTEGER NOT NULL,
   description TEXT,
   adult BOOLEAN NOT NULL,
   published_at TEXT NOT NULL,
   updated_at TEXT NOT NULL DEFAULT (STRFTIME('%Y-%m-%dT%H:%M:%SZ', 'now')),
   FOREIGN KEY (shop_subdomain) REFERENCES shops(subdomain) ON DELETE CASCADE,
   FOREIGN KEY (sub_category) REFERENCES sub_categories(id) ON DELETE CASCADE
);
CREATE TABLE shops (
   subdomain TEXT PRIMARY KEY NOT NULL,
   name TEXT NOT NULL,
   thumbnail_url TEXT
);
CREATE TABLE parent_categories (
   id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
   name TEXT NOT NULL,
   UNIQUE(name)
);
CREATE TABLE sub_categories (
   id INTEGER PRIMARY KEY NOT NULL,
   name TEXT NOT NULL,
   parent_category_id INTEGER NOT NULL,
   UNIQUE(name),
   FOREIGN KEY (parent_category_id) REFERENCES parent_categories(id) ON DELETE CASCADE
);
CREATE TABLE booth_tags (
   name TEXT PRIMARY KEY NOT NULL
);
CREATE TABLE booth_item_tag_relations (
   booth_item_id INTEGER NOT NULL,
   tag TEXT NOT NULL,
   FOREIGN KEY (booth_item_id) REFERENCES booth_items(id) ON DELETE CASCADE,
   FOREIGN KEY (tag) REFERENCES booth_tags(name) ON DELETE CASCADE,
   UNIQUE(booth_item_id, tag)
);
CREATE TABLE booth_item_variations (
   id INTEGER PRIMARY KEY NOT NULL,
   booth_item_id INTEGER NOT NULL,
   variation_name TEXT, order_id INTEGER,
   FOREIGN KEY (booth_item_id) REFERENCES booth_items(id) ON DELETE CASCADE
);
CREATE TABLE booth_item_update_history (
   booth_item_id INTEGER NOT NULL,
   last_updated_at TEXT NOT NULL DEFAULT (STRFTIME('%Y-%m-%dT%H:%M:%SZ', 'now')),
   UNIQUE(booth_item_id),
   FOREIGN KEY (booth_item_id) REFERENCES booth_items(id) ON DELETE CASCADE
);
CREATE TABLE overwritten_booth_items (
   booth_item_id INTEGER PRIMARY KEY NOT NULL,
   name TEXT,
   description TEXT,
   adult BOOLEAN,
   FOREIGN KEY (booth_item_id) REFERENCES booth_items(id) ON DELETE CASCADE
);
CREATE TABLE overwritten_booth_item_tags (
   booth_item_id INTEGER NOT NULL,
   tag TEXT NOT NULL,
   FOREIGN KEY (booth_item_id) REFERENCES booth_items(id) ON DELETE CASCADE,
   UNIQUE(booth_item_id, tag)
);
CREATE TABLE registered_items (
   id TEXT PRIMARY KEY NOT NULL,
   booth_item_id INTEGER,
   created_at TEXT NOT NULL DEFAULT (STRFTIME('%Y-%m-%dT%H:%M:%SZ', 'now')),
   updated_at TEXT NOT NULL DEFAULT (STRFTIME('%Y-%m-%dT%H:%M:%SZ', 'now')), user_item_info_id INTEGER REFERENCES user_item_info(id) ON DELETE CASCADE, files_updated_at TEXT,
   FOREIGN KEY (booth_item_id) REFERENCES booth_items(id) ON DELETE CASCADE
);
CREATE TABLE lists (
   id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
   title TEXT NOT NULL,
   description TEXT,
   created_at TEXT NOT NULL DEFAULT (STRFTIME('%Y-%m-%dT%H:%M:%SZ', 'now')),
   updated_at TEXT NOT NULL DEFAULT (STRFTIME('%Y-%m-%dT%H:%M:%SZ', 'now'))
, sort_order TEXT NOT NULL DEFAULT '"FilesUpdatedAt"', sort_reverse BOOLEAN NOT NULL DEFAULT TRUE);
CREATE TABLE list_items (
   id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
   list_id INTEGER NOT NULL,
   item_id TEXT NOT NULL,
   added_at TEXT NOT NULL DEFAULT (STRFTIME('%Y-%m-%dT%H:%M:%SZ', 'now')),
   FOREIGN KEY (list_id) REFERENCES lists(id) ON DELETE CASCADE,
   FOREIGN KEY (item_id) REFERENCES registered_items(id) ON DELETE CASCADE,
   UNIQUE(list_id, item_id)
);
CREATE TABLE smart_lists (
   id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
   title TEXT NOT NULL,
   description TEXT,
   created_at TEXT NOT NULL DEFAULT (STRFTIME('%Y-%m-%dT%H:%M:%SZ', 'now')),
   updated_at TEXT NOT NULL DEFAULT (STRFTIME('%Y-%m-%dT%H:%M:%SZ', 'now'))
, sort_order TEXT NOT NULL DEFAULT '"FilesUpdatedAt"', sort_reverse BOOLEAN NOT NULL DEFAULT TRUE);
CREATE TABLE smart_list_criteria (
   id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
   smart_list_id INTEGER NOT NULL,
   text TEXT,
   category_id INTEGER,
   subcategory_id INTEGER,
   age_restriction TEXT NOT NULL DEFAULT 'all' CHECK(age_restriction IN ('all', 'adult_only', 'safe')),
   FOREIGN KEY (smart_list_id) REFERENCES smart_lists(id) ON DELETE CASCADE,
   FOREIGN KEY (category_id) REFERENCES parent_categories(id) ON DELETE SET NULL,
   FOREIGN KEY (subcategory_id) REFERENCES sub_categories(id) ON DELETE SET NULL
);
CREATE TABLE smart_list_tags (
   id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
   smart_list_id INTEGER NOT NULL,
   tag TEXT NOT NULL,
   FOREIGN KEY (smart_list_id) REFERENCES smart_lists(id) ON DELETE CASCADE,
   UNIQUE(smart_list_id, tag)
);
CREATE TABLE notifications (
   id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
   title TEXT,
   content TEXT NOT NULL,
   read INTEGER NOT NULL DEFAULT 0,
   created_at TEXT NOT NULL DEFAULT (STRFTIME('%Y-%m-%dT%H:%M:%SZ', 'now'))
, referenced_variation_id INTEGER
REFERENCES booth_item_variations(id) ON DELETE CASCADE);
CREATE TABLE preferences (
    id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
    theme TEXT NOT NULL,
    language TEXT NOT NULL,
    item_directory_path BLOB NOT NULL
, auto_extract_archive BOOLEAN NOT NULL DEFAULT TRUE, show_hidden_files BOOLEAN NOT NULL DEFAULT FALSE);
CREATE TABLE user_item_info (
   id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
   name TEXT NOT NULL,
   shop_name TEXT NOT NULL,
   thumbnail_filename TEXT,
   sub_category INTEGER,
   description TEXT,
   adult BOOLEAN NOT NULL,
   created_at TEXT NOT NULL DEFAULT (STRFTIME('%Y-%m-%dT%H:%M:%SZ', 'now')),
   updated_at TEXT NOT NULL DEFAULT (STRFTIME('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
CREATE TABLE tos_agreements (
  version INTEGER PRIMARY KEY NOT NULL,
  agreed_at TEXT NOT NULL DEFAULT (STRFTIME('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
CREATE TABLE filter_tag_history (
    tag TEXT NOT NULL PRIMARY KEY,
    updated_at TEXT NOT NULL
);
CREATE TABLE analytics_identity (
    id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
    ga_client_id TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE top_page_sort (
    id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
    sort_order TEXT NOT NULL,
    reverse BOOLEAN NOT NULL
);
insert into schema_version values (20261112);
insert into parent_categories (name) values ('3Dモデル');
