import users from "lucide/icons/users.svg?raw";
import ticket from "lucide/icons/ticket.svg?raw";
import receipt from "lucide/icons/receipt.svg?raw";
import book from "lucide/icons/book-open.svg?raw";
import settings from "lucide/icons/settings-2.svg?raw";
import search from "lucide/icons/search.svg?raw";
import plus from "lucide/icons/plus.svg?raw";
import download from "lucide/icons/download.svg?raw";
import dots from "lucide/icons/ellipsis.svg?raw";
import copy from "lucide/icons/copy.svg?raw";
import check from "lucide/icons/check.svg?raw";
import x from "lucide/icons/x.svg?raw";
import lock from "lucide/icons/lock-keyhole.svg?raw";
import logout from "lucide/icons/log-out.svg?raw";
import wallet from "lucide/icons/wallet.svg?raw";
import mail from "lucide/icons/mail.svg?raw";
import key from "lucide/icons/key-round.svg?raw";
import route from "lucide/icons/route.svg?raw";
import activity from "lucide/icons/activity.svg?raw";
import coins from "lucide/icons/coins.svg?raw";
import flame from "lucide/icons/flame.svg?raw";
import gpu from "lucide/icons/cpu.svg?raw";
import pause from "lucide/icons/pause.svg?raw";
import play from "lucide/icons/play.svg?raw";
import pencil from "lucide/icons/pencil.svg?raw";
import columns from "lucide/icons/columns-3.svg?raw";
import menu from "lucide/icons/menu.svg?raw";
import gift from "lucide/icons/gift.svg?raw";
import clock from "lucide/icons/clock-3.svg?raw";
import hash from "lucide/icons/hash.svg?raw";
import zap from "lucide/icons/zap.svg?raw";
import shield from "lucide/icons/shield-check.svg?raw";
import calendar from "lucide/icons/calendar.svg?raw";
import chevron from "lucide/icons/chevron-down.svg?raw";
import qrCode from "lucide/icons/qr-code.svg?raw";
import sliders from "lucide/icons/sliders-horizontal.svg?raw";
import arrowUpRight from "lucide/icons/arrow-up-right.svg?raw";

export const icon = {
  users, ticket, receipt, book, settings, search, plus, download, dots, copy, check, x,
  lock, logout, wallet, mail, key, route, activity, coins, flame, gpu, pause, play, pencil,
  columns, menu, gift, clock, hash, zap, shield, calendar, chevron, qrCode, sliders, arrowUpRight,
} as const;
export type IconName = keyof typeof icon;
/** Inline an SVG string (lucide-static raw) sized by the surrounding CSS. */
export const ic = (name: IconName) => icon[name];
