-- Hẹn giờ thẳng trên Facebook (không qua Make): lưu mã bài Facebook đã hẹn để đổi giờ, huỷ và chống đăng trùng.
-- Chạy một lần trong Console của D1 database "serene-content" (binding DB). Chạy trước khi bật FB_DIRECT = on.
ALTER TABLE posts ADD COLUMN fb_post_id TEXT NOT NULL DEFAULT '';
