---
layout: layouts/base.njk
title: Travel Journal
date: 2026-12-04
description: Reiseberichte und gesammelte Orte & Tracks auf der Karte.
tags: []
---

# Unsere Reiseberichte

Hier findest du Reiseberichte sowie die interaktive [Reisekarte](/travel/map/).

## Wo wir uns so rumtreiben

<ul>{% for post in collections.travel %}{% if post.url != page.url and post.url != "/travel/map/" and post.url != "/travel/map/edit/" %}<li><a href="{{ post.url }}">{{ post.data.title }}</a> - {{ post.date | dateDisplay }}</li>{% endif %}{% endfor %}</ul>
