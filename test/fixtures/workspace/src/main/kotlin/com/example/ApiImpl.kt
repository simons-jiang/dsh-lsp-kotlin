package com.example

class ApiImpl : Api {
    override fun detail(id: Long): String = "order-$id"

    override fun defaultName(): String = "impl"
}
