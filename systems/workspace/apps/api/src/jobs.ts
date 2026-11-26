/**
 * Registry handler job: import các module route (chúng đăng ký handler bằng registerJobHandler khi được import).
 * Worker riêng tiến trình (apps/worker) import file này để dùng cùng handler với API.
 */
import "./routes";
export { registeredHandlers } from "@taki/runtime";
