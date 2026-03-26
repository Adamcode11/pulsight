# Reverse Proxy (Pulsight)

## Caddy
```
pulsight.yourdomain.com {
  reverse_proxy localhost:9090
}
```

## Nginx
```
server {
  listen 80;
  server_name pulsight.yourdomain.com;

  location / {
    proxy_pass http://localhost:9090;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  }
}
```
