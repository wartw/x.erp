# x.erp Docker 镜像：群晖、威联通、Unraid、绿联、极空间等任何能跑 Docker 的机器都能用
#   docker run -d --name xerp -p 8686:8686 -v ./xerp-data:/data --restart unless-stopped ghcr.io/wartw/xerp
# 数据全部在 /data（数据库、每日自动备份、日志），升级镜像不丢数据。
# 外部备份：另外挂载 -v ./xerp-backup:/backup，再到 系统设置 → 数据 → 异地备份 开启。
# 初始密码：推荐通过 -e XERP_ADMIN_PASSWORD=... 指定强密码；若未设置，首次启动将随机生成 12 位一次性初始密码（见 docker logs 与 /data/initial-admin-password.txt），首次登录后强制修改。
FROM node:22-alpine

WORKDIR /app
COPY src/server.js src/portal.js src/open-api.js src/gap-features.js src/tax-money.js src/currency.js src/security-config.js src/ledger-paths.js src/accounting.js src/agri-grain.js src/ecommerce-analytics.js src/backup-offsite.js src/notify-chat.js src/zip-lite.js src/login-guard.js src/branding.js src/category-tree.js src/maintenance-admin.js src/client-ip.js src/archive.js src/auth-factors.js src/auth-policy.js src/social-login.js src/public-image-sanitize.js src/qr-svg.js src/self-update.js src/xlsx-cell-patch.js src/inventory-overview.js src/special-materials.js src/help-tw.json src/index.html ./
COPY src/vendor ./vendor
COPY extensions ./extensions

# XERP_PLAT：标记为 Docker 安装；XERP_BASE_CURRENCY：本位币（新台币，原人民币标示一次改标，不换算）；XERP_BACKUP_DIR：外部备份文件夹（需另外挂载，见 docker-compose.yml）；XERP_TRUST_PROXY=1：Docker 一律在反向代理（Cloudflare/nginx）后，信任私网/桥接 peer 的 CF-Connecting-IP / X-Forwarded-For 以取得真实客户端 IP（非私网 peer 仍忽略标头，不受伪造影响）；TZ：单据日期、每日备份按北京时间
ENV NODE_ENV=production \
    XERP_PLAT=docker \
    XERP_BACKUP_DIR=/backup \
    XERP_BASE_CURRENCY=TWD \
    XERP_DATA_LOCALE=zh-TW \
    XERP_TRUST_PROXY=1 \
    TZ=Asia/Shanghai

# 用 root 运行：NAS 上挂载的共享文件夹属主各不相同，用普通用户经常写不进去
VOLUME /data
EXPOSE 8686
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD wget -qO- http://127.0.0.1:8686/api/ping >/dev/null || exit 1

CMD ["node", "portal.js", "--data", "/data", "--port", "8686"]
